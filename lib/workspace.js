const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { withLock } = require('./locks');
const { redactSecrets } = require('./git-secrets');

/**
 * Persistent server-side working copies.
 *
 * A workspace is a clone kept between requests, identified by
 * provider + project + source branch. Users always edit the dedicated work
 * branch (`formatter` by default): the source branch is only ever read, and
 * publishing means pushing the work branch and opening a merge request.
 *
 * Nothing reaches the forge before the user publishes: opening a project only
 * ever reads, and the setup wizard commits `.formatter.yml` locally (see
 * `commitLocal`). The work branch therefore appears on the forge at the first
 * « Publier » and not before.
 *
 * Credentials are passed per command through `http.extraHeader`, so no token
 * is ever written to `.git/config` or to any file on the server.
 */

const WORKSPACE_ROOT = path.join(__dirname, '..', 'git-repos', 'ws');
const CLONE_TIMEOUT_MS = parseInt(process.env.GIT_TIMEOUT_MS || '120000', 10);

// Bookkeeping about a working copy, stored inside `.git` so that `reset --hard`
// and `clean -fd` never remove it. It carries no credential and no repository
// URL: only what identifies the project and the state of the local branch.
const STATE_FILE = 'formatter-workspace.json';

// The shared draft, persisted next to the bookkeeping — inside `.git`, and for
// the same reason: the working tree is a scratch area that `reset --hard` and
// `clean -fd` wipe at every request (see `syncWorkBranch`), so a draft written
// there would not survive the next click. Being outside the tree also keeps
// `git status` clean and the draft out of every diff and commit.
const DRAFT_FILE = 'formatter-draft.json';

function workspaceKey({ providerId, projectId, sourceBranch, workBranch }) {
  return crypto
    .createHash('md5')
    .update(`${providerId}\u0000${projectId}\u0000${sourceBranch}\u0000${workBranch}`)
    .digest('hex');
}

// Build the Basic credential git will send. GitLab accepts `oauth2:<token>`
// for personal access tokens, and plain user:password otherwise.
function basicCredential(credentials) {
  if (!credentials || !credentials.secret) return null;
  const username = credentials.username || 'oauth2';
  return Buffer.from(`${username}:${credentials.secret}`).toString('base64');
}

function gitEnvironment() {
  return {
    ...process.env,
    // Never let git block on an interactive credential or host prompt.
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GCM_INTERACTIVE: 'never',
    LC_ALL: 'C'
  };
}

// Global `-c` options prepended to every git invocation.
function globalGitArgs(credentials) {
  const args = ['-c', 'credential.helper='];

  const basic = basicCredential(credentials);
  if (basic) {
    args.push('-c', `http.extraHeader=Authorization: Basic ${basic}`);
  }

  const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (proxy) {
    args.push('-c', `http.proxy=${proxy}`);
  }

  if (process.env.GIT_SSL_NO_VERIFY === 'true') {
    args.push('-c', 'http.sslVerify=false');
  }

  return args;
}

// Strip anything credential-shaped before a git error reaches a log or a user.
// The secret itself is handed over because Node echoes the whole command line
// (credential header included) in the message of a failed `execFileSync`.
function scrub(message, credentials) {
  return redactSecrets(message, [credentials && credentials.secret]);
}

// La sortie d'un `git diff` dépasse vite le mégaoctet que Node accorde par
// défaut : au-delà, `execFileSync` échoue en ENOBUFS et ne rend que le début du
// patch. Un aperçu amputé de sa fin est pire qu'une erreur — il donne à croire
// que le reste ne change pas.
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function runGit(args, { cwd, credentials, allowFailure = false } = {}) {
  const fullArgs = [...globalGitArgs(credentials), ...args];
  try {
    const output = execFileSync('git', fullArgs, {
      cwd,
      env: gitEnvironment(),
      encoding: 'utf8',
      timeout: CLONE_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    return { ok: true, stdout: (output || '').trim(), stderr: '' };
  } catch (error) {
    const stderr = scrub(error.stderr || error.message, credentials);
    if (allowFailure) {
      return { ok: false, stdout: scrub(error.stdout || '', credentials).trim(), stderr };
    }
    const wrapped = new Error(`Commande git « ${args[0]} » en échec : ${stderr}`);
    wrapped.gitStderr = stderr;
    throw wrapped;
  }
}

function hasCommits(dir) {
  return runGit(['rev-parse', '--verify', 'HEAD'], { cwd: dir, allowFailure: true }).ok;
}

function localBranchExists(dir, branch) {
  return runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: dir, allowFailure: true }).ok;
}

// `descendant` contient-il déjà `ancestor` ? Autrement dit : la branche locale
// prolonge-t-elle la version publiée, ou en a-t-elle divergé ?
function isAncestor(dir, ancestor, descendant) {
  return runGit(['merge-base', '--is-ancestor', ancestor, descendant], { cwd: dir, allowFailure: true }).ok;
}

function statePath(dir) {
  return path.join(dir, '.git', STATE_FILE);
}

function readState(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(dir), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeState(dir, patch) {
  const next = { ...readState(dir), ...patch };
  try {
    fs.writeFileSync(statePath(dir), JSON.stringify(next), 'utf8');
  } catch (e) {
    console.warn(`[Workspace] État de la copie de travail non écrit : ${e.message}`);
  }
  return next;
}

// Name of the work branch holding unpublished local commits, or null.
function pendingBranch(dir) {
  const value = readState(dir).pendingBranch;
  return value ? String(value) : null;
}

// Does this working copy hold a commit that was never pushed?
// Either the `.formatter.yml` prepared by the setup wizard, or a change of
// project settings made afterwards: both wait for the next publication.
function hasPendingCommit(workspace) {
  return pendingBranch(workspace.dir) === workspace.workBranch;
}

// Rebuilt on another source branch: the remote work branch is no longer an
// ancestor, so publishing has to replace it.
function isDiverged(workspace) {
  return readState(workspace.dir).divergedFrom === workspace.workBranch;
}

/**
 * Locate the working copies already present for a project, most recently
 * opened first. Used to answer « is this project already being worked on? »
 * without cloning anything.
 */
function findLocal({ providerId, projectId }) {
  let entries;
  try {
    entries = fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true });
  } catch (e) {
    return [];
  }

  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const dir = path.join(WORKSPACE_ROOT, entry.name);
      const state = readState(dir);
      return { dir, key: entry.name, ...state };
    })
    .filter(state => state.providerId === providerId && String(state.projectId) === String(projectId))
    .sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
}

/* ------------------------------------------------------------------ *
 * Brouillon partagé persistant
 *
 * The room keeps the work in progress in memory; this is its copy on disk, so
 * that a restarted process — or a draft older than `FORMATTER_DRAFT_TTL_MS` —
 * does not throw away what nobody has published yet. Addressed by project rather
 * than by directory: the real-time layer knows the project, never the clone.
 * ------------------------------------------------------------------ */

// Which working copy carries the draft of this work branch. A project may have
// several copies here — one per source branch already visited — and the most
// recently opened is the one being worked on.
function draftHost({ providerId, projectId, workBranch }) {
  return findLocal({ providerId, projectId })
    .find(entry => entry.workBranch === workBranch) || null;
}

function draftFile(dir) {
  return path.join(dir, '.git', DRAFT_FILE);
}

/**
 * Read the persisted draft of a project, as the list of scope entries the room
 * holds in memory (one per document of a multi-document schema).
 * Returns an empty list when there is nothing to restore.
 */
function readDraft(project) {
  const host = draftHost(project);
  if (!host) return [];

  try {
    const parsed = JSON.parse(fs.readFileSync(draftFile(host.dir), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    // Une entrée sans valeurs exploitables ne restaurerait rien et viderait le
    // formulaire de l'arrivant : elle est écartée ici plutôt que servie.
    return parsed.filter(entry =>
      entry && typeof entry === 'object'
      && entry.values && typeof entry.values === 'object'
      && Object.keys(entry.values).length > 0);
  } catch (e) {
    // Absent (le cas courant) ou illisible : il n'y a simplement rien à reprendre.
    return [];
  }
}

// Persist the draft. Best-effort by design: losing it costs a restoration, and
// must never make the edit that triggered the write fail.
function writeDraft(project, entries) {
  const host = draftHost(project);
  if (!host) return false;

  try {
    fs.writeFileSync(draftFile(host.dir), JSON.stringify(entries), 'utf8');
    return true;
  } catch (e) {
    console.warn(`[Workspace] Brouillon non persisté : ${e.message}`);
    return false;
  }
}

/**
 * Forget the persisted draft of a project, whichever copy carries it.
 *
 * Addressed by project, like `readDraft` / `writeDraft`, for the real-time layer
 * which knows the project and never the clone: a resync makes the draft void —
 * it describes the base that was just replaced (cf. `realtime.notifyResync`).
 */
function dropDraft(project) {
  const host = draftHost(project);
  if (host) clearDraft(host.dir);
}

// Forget the persisted draft: what it held is now on the forge.
function clearDraft(dir) {
  try {
    fs.rmSync(draftFile(dir), { force: true });
  } catch (e) {
    console.warn(`[Workspace] Brouillon non effacé : ${e.message}`);
  }
}

function remoteBranchExists(dir, branch, credentials) {
  const result = runGit(['ls-remote', '--heads', 'origin', branch], { cwd: dir, credentials, allowFailure: true });
  return result.ok && result.stdout.length > 0;
}

function cloneRepository(dir, repoUrl, sourceBranch, credentials) {
  fs.mkdirSync(dir, { recursive: true });

  const shallow = runGit(
    ['clone', '--no-tags', '--depth', '1', '--branch', sourceBranch, repoUrl, dir],
    { credentials, allowFailure: true }
  );
  if (shallow.ok) return;

  console.warn(`[Workspace] Clone superficiel impossible (${shallow.stderr}), tentative de clone complet.`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  runGit(['clone', '--no-tags', repoUrl, dir], { credentials });
}

/**
 * Ensure a clean checkout of the work branch exists locally.
 * The remote is authoritative as soon as the work branch exists there, since
 * every published change is committed and pushed straight away. The single
 * exception is a commit that only lives here — `.formatter.yml`, prepared by the
 * setup wizard or réécrit par la fenêtre des paramètres — which must survive
 * until the user publishes it, y compris quand la branche de travail est déjà
 * publiée : la copie locale la prolonge alors d'un commit.
 */
function syncWorkBranch(dir, { repoUrl, sourceBranch, workBranch, credentials, resync = false }) {
  runGit(['remote', 'set-url', 'origin', repoUrl], { cwd: dir, allowFailure: true });

  if (hasCommits(dir)) {
    runGit(['reset', '--hard'], { cwd: dir, allowFailure: true });
    runGit(['clean', '-fd'], { cwd: dir, allowFailure: true });
  }

  const workBranchExisted = remoteBranchExists(dir, workBranch, credentials);

  // Resynchronisation encore locale : la branche reconstruite ici ne descend plus
  // de la version publiée, et c'est elle qui fait autorité jusqu'à la publication,
  // qui la remplacera sur demande explicite. La replacer sur ce que dit la forge
  // annulerait silencieusement la resynchronisation — au premier aperçu des
  // modifications, à la réouverture du projet, ou chez le participant qui recharge
  // son formulaire après l'annonce.
  if (!resync && readState(dir).divergedFrom === workBranch && localBranchExists(dir, workBranch)) {
    runGit(['checkout', workBranch], { cwd: dir });
    return {
      workBranchExisted,
      isEmptyRepo: false,
      pendingCommit: pendingBranch(dir) === workBranch,
      diverged: true
    };
  }

  const claimsPending = !resync
    && pendingBranch(dir) === workBranch
    && localBranchExists(dir, workBranch);

  // A resync rebuilds the work branch from the requested source branch; only a
  // plain open follows the published work branch.
  const branchToFetch = (workBranchExisted && !resync) ? workBranch : sourceBranch;
  const fetched = runGit(
    ['fetch', '--no-tags', '--depth', '1', 'origin', branchToFetch],
    { cwd: dir, credentials, allowFailure: true }
  );

  // Le commit local n'est conservé que s'il prolonge la version publiée. Si
  // quelqu'un a publié autre chose entre-temps, la forge fait autorité et il est
  // abandonné (l'assistant se relance au besoin).
  const pending = claimsPending
    && (!workBranchExisted || (fetched.ok && isAncestor(dir, 'FETCH_HEAD', workBranch)));

  // Never rewind onto the fetched branch while an unpublished commit is waiting:
  // that would silently throw the prepared manifest away.
  if (pending) {
    runGit(['checkout', workBranch], { cwd: dir });
    return {
      workBranchExisted,
      isEmptyRepo: false,
      pendingCommit: true,
      // Une resynchronisation antérieure garde son verdict : la publication
      // devra toujours remplacer la branche.
      diverged: readState(dir).divergedFrom === workBranch
    };
  }

  // Le marqueur d'attente n'est levé qu'au moment où la branche locale est
  // réellement replacée sur la version distante, plus bas : une simple panne de
  // réseau ne doit pas condamner un commit encore présent ici.
  if (!fetched.ok) {
    // An empty repository has nothing to fetch; start the work branch from scratch.
    if (!hasCommits(dir)) {
      runGit(['checkout', '-B', workBranch], { cwd: dir, allowFailure: true });
      writeState(dir, { pendingBranch: null, divergedFrom: null });
      return { workBranchExisted: false, isEmptyRepo: true, pendingCommit: false, diverged: false };
    }
    throw new Error(`Impossible de récupérer la branche « ${branchToFetch} » : ${fetched.stderr}`);
  }

  runGit(['checkout', '-B', workBranch, 'FETCH_HEAD'], { cwd: dir, credentials });

  // Rebuilding on the source branch while the work branch is published means the
  // published history is no longer an ancestor: publishing will have to replace it.
  const diverged = resync && workBranchExisted;
  writeState(dir, { pendingBranch: null, divergedFrom: diverged ? workBranch : null });

  return { workBranchExisted, isEmptyRepo: false, pendingCommit: false, diverged };
}

/**
 * Open (creating or refreshing) the working copy for a project.
 * Serialized per workspace so concurrent users share one directory safely.
 */
async function open({ providerId, projectId, repoUrl, sourceBranch, workBranch, credentials, resync = false }) {
  if (!repoUrl) throw new Error("URL du dépôt introuvable pour ce projet.");
  if (!sourceBranch) throw new Error('Branche source non spécifiée.');

  const key = workspaceKey({ providerId, projectId, sourceBranch, workBranch });
  const dir = path.join(WORKSPACE_ROOT, key);

  return withLock(key, async () => {
    const isNew = !fs.existsSync(path.join(dir, '.git'));
    if (isNew) {
      console.log(`[Workspace] Clonage du projet ${projectId} (branche ${sourceBranch}) dans ${key}...`);
      cloneRepository(dir, repoUrl, sourceBranch, credentials);
    }

    const state = syncWorkBranch(dir, { repoUrl, sourceBranch, workBranch, credentials, resync });

    // Lets `findLocal` recognise this copy later. No credential, no repository
    // URL: only the public coordinates of the project.
    writeState(dir, { providerId, projectId: String(projectId), sourceBranch, workBranch, openedAt: Date.now() });

    return {
      key,
      dir,
      providerId,
      projectId,
      sourceBranch,
      workBranch,
      created: isNew,
      ...state
    };
  });
}

// Erase the given working copies, one lock at a time: a concurrent request must
// never find a half-deleted directory. Returns the keys actually dropped.
async function removeCopies(entries) {
  for (const entry of entries) {
    await withLock(entry.key, async () => {
      fs.rmSync(entry.dir, { recursive: true, force: true });
    });
  }

  return entries.map(entry => entry.key);
}

/**
 * Drop every working copy of a project except the one just opened.
 * A resync changes the source branch, hence the workspace identity: the stale
 * copies would otherwise keep answering « already in progress » with an
 * outdated base branch.
 */
async function pruneOtherCopies({ providerId, projectId }, keepKey) {
  const stale = findLocal({ providerId, projectId }).filter(entry => entry.key !== keepKey);
  await removeCopies(stale);
  return stale.length;
}

/**
 * Drop every working copy of a project from disk — the « supprimer la copie
 * locale » action.
 *
 * All of them, and not just the one currently open: a project can have several
 * here, one per source branch already visited, and any leftover would keep
 * answering « projet en cours » with a base the user just discarded. Nothing is
 * sent to the forge; the next open clones again.
 */
async function removeAll({ providerId, projectId }) {
  return removeCopies(findLocal({ providerId, projectId }));
}

function resolveInside(dir, relativePath) {
  const target = path.resolve(dir, relativePath);
  const root = path.resolve(dir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`Chemin hors du dépôt refusé : ${relativePath}`);
  }
  return target;
}

function readFile(workspace, relativePath) {
  if (!relativePath) return null;
  const target = resolveInside(workspace.dir, relativePath);
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
  return fs.readFileSync(target, 'utf8');
}

function writeFiles(workspace, files) {
  const written = [];
  files.forEach(file => {
    if (!file || !file.path || file.content === undefined || file.content === null) return;
    const target = resolveInside(workspace.dir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, 'utf8');
    written.push(file.path.replace(/\\/g, '/'));
  });
  return written;
}

/**
 * Remove files from the working copy — le fichier généré et les valeurs quittant
 * leur ancien chemin après un changement de paramètres. Un chemin déjà absent est
 * simplement ignoré : le déplacement reste idempotent.
 */
function deleteFiles(workspace, paths) {
  const removed = [];
  (paths || []).forEach(relativePath => {
    if (!relativePath) return;
    const target = resolveInside(workspace.dir, relativePath);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return;
    fs.unlinkSync(target);
    removed.push(String(relativePath).replace(/\\/g, '/'));
  });
  return removed;
}

function discardWorkingTree(workspace) {
  // L'index d'abord : l'aperçu y déclare les fichiers neufs (`add --intent-to-add`)
  // pour les faire apparaître dans le diff, et `checkout` refuse de restaurer un
  // chemin dont l'index annonce un contenu que HEAD ne connaît pas.
  runGit(['reset', '--quiet'], { cwd: workspace.dir, allowFailure: true });
  runGit(['checkout', '--', '.'], { cwd: workspace.dir, allowFailure: true });
  runGit(['clean', '-fd'], { cwd: workspace.dir, allowFailure: true });
}

/**
 * Write the candidate files, capture the diff, then restore the working tree.
 * Powers the "what am I about to push?" preview without creating a commit.
 */
async function previewChanges(workspace, files, removals) {
  return withLock(workspace.key, async () => {
    try {
      writeFiles(workspace, files);
      // Un fichier qui quitte le projet — sortie conditionnelle refermée, chemin
      // déplacé par un changement de valeurs — doit apparaître comme supprimé
      // dans l'aperçu, pas disparaître en silence à la publication.
      deleteFiles(workspace, removals);

      const untracked = runGit(['ls-files', '--others', '--exclude-standard'], { cwd: workspace.dir, allowFailure: true });
      const newFiles = untracked.stdout ? untracked.stdout.split('\n').filter(Boolean) : [];

      // Une première publication n'a que des fichiers neufs, que `git diff`
      // ignore : les déclarer dans l'index sans les ajouter (`--intent-to-add`)
      // les fait apparaître dans le patch, contenu complet en lignes ajoutées.
      // L'index est remis à HEAD par discardWorkingTree, rien n'est commité.
      newFiles.forEach(file => runGit(['add', '--intent-to-add', '--', file], {
        cwd: workspace.dir,
        allowFailure: true
      }));

      const stat = runGit(['--no-pager', 'diff', '--stat'], { cwd: workspace.dir, allowFailure: true });
      const patch = runGit(['--no-pager', 'diff', '--no-color'], { cwd: workspace.dir, allowFailure: true });

      return {
        stat: stat.stdout,
        patch: patch.stdout,
        newFiles,
        // Un patch que git n'a pas pu rendre en entier ne doit pas passer pour
        // l'inventaire complet des modifications : le client le signale.
        patchIncomplete: !patch.ok,
        patchError: patch.ok ? null : patch.stderr,
        hasChanges: !!(stat.stdout || newFiles.length)
      };
    } finally {
      discardWorkingTree(workspace);
    }
  });
}

// Stage the given files — écritures et suppressions — and commit them if
// anything actually changed. Returns the paths touched and whether a commit was
// created. `git add` sur un chemin effacé enregistre sa suppression.
function stageAndCommit(workspace, { files, removals, message, author }) {
  const { dir } = workspace;

  const written = writeFiles(workspace, files);
  const removed = deleteFiles(workspace, removals);
  if (written.length === 0 && removed.length === 0) {
    throw new Error('Aucun fichier à écrire : vérifiez les sorties du schéma et outputs dans .formatter.yml.');
  }

  [...written, ...removed].forEach(file => runGit(['add', '--', file], { cwd: dir }));

  const staged = runGit(['diff', '--cached', '--quiet'], { cwd: dir, allowFailure: true });
  if (staged.ok) {
    return { written, removed, committed: false };
  }

  runGit([
    '-c', `user.name=${author && author.name ? author.name : 'Dynamic Form Formatter'}`,
    '-c', `user.email=${author && author.email ? author.email : 'formatter@local'}`,
    'commit', '-m', message || 'chore(formatter): mise à jour de la configuration'
  ], { cwd: dir });

  return { written, removed, committed: true };
}

/**
 * Commit on the work branch without touching the forge.
 * Used by the setup wizard et par la fenêtre des paramètres : `.formatter.yml` is
 * prepared here and only reaches the remote — creating the work branch, ou en
 * prolongeant celle déjà publiée — when the user publishes.
 */
async function commitLocal(workspace, { files, removals, message, author }) {
  return withLock(workspace.key, async () => {
    const { dir, workBranch, sourceBranch } = workspace;

    const { written, removed, committed } = stageAndCommit(workspace, { files, removals, message, author });
    if (committed) writeState(dir, { pendingBranch: workBranch });

    return {
      committed,
      pending: pendingBranch(dir) === workBranch,
      commit: committed ? runGit(['rev-parse', '--short', 'HEAD'], { cwd: dir, allowFailure: true }).stdout : null,
      workBranch,
      sourceBranch,
      files: written,
      removed
    };
  });
}

/**
 * Write, commit and push the work branch.
 * Refreshes from the remote first so a concurrent push from another user is
 * never silently dropped from history.
 */
async function commitAndPush(workspace, { files, removals, message, author, credentials, force = false }) {
  return withLock(workspace.key, async () => {
    const { dir, workBranch, sourceBranch } = workspace;

    // Rebuilt on another source branch: the published work branch is not an
    // ancestor any more, so it can only be replaced — and only on request.
    const diverged = readState(dir).divergedFrom === workBranch;
    if (diverged && !force) {
      const error = new Error(
        `La branche de travail « ${workBranch} » a été resynchronisée depuis « ${sourceBranch} » : `
        + `la publier remplacera la version présente sur la forge. Confirmez le remplacement pour continuer.`
      );
      error.code = 'FORCE_REQUIRED';
      throw error;
    }

    // A commit waiting here has no counterpart on the forge: refreshing would
    // reset it away. Otherwise the remote branch is the base to build on.
    const pending = pendingBranch(dir) === workBranch;
    if (!pending && !diverged && remoteBranchExists(dir, workBranch, credentials)) {
      const refreshed = runGit(
        ['fetch', '--no-tags', '--depth', '1', 'origin', workBranch],
        { cwd: dir, credentials, allowFailure: true }
      );
      if (refreshed.ok) {
        runGit(['reset', '--hard', 'FETCH_HEAD'], { cwd: dir, allowFailure: true });
      }
    }

    const { written, removed, committed } = stageAndCommit(workspace, { files, removals, message, author });

    // Nothing new in the form and nothing waiting: the forge is already up to date.
    if (!committed && !pending && !diverged) {
      return {
        pushed: false,
        hasChanges: false,
        workBranch,
        sourceBranch,
        files: written,
        removed
      };
    }

    const pushed = runGit(
      ['push', ...(diverged ? ['--force'] : []), 'origin', `HEAD:refs/heads/${workBranch}`],
      { cwd: dir, credentials, allowFailure: true }
    );

    if (!pushed.ok) {
      throw new Error(`Push refusé par le serveur Git : ${pushed.stderr}`);
    }

    writeState(dir, { pendingBranch: null, divergedFrom: null });

    // Ce que le brouillon gardait vient d'atteindre la forge : le conserver
    // ferait annoncer « modifications non publiées » sur du travail publié.
    clearDraft(dir);

    const commitSha = runGit(['rev-parse', '--short', 'HEAD'], { cwd: dir, allowFailure: true }).stdout;

    return {
      pushed: true,
      hasChanges: committed,
      // True when this push is what created the work branch on the forge.
      workBranchCreated: pending,
      // True when it replaced a published work branch after a resync.
      workBranchReplaced: diverged,
      commit: commitSha,
      workBranch,
      sourceBranch,
      files: written,
      removed
    };
  });
}

module.exports = {
  WORKSPACE_ROOT,
  workspaceKey,
  open,
  findLocal,
  pruneOtherCopies,
  removeAll,
  readDraft,
  writeDraft,
  dropDraft,
  readFile,
  writeFiles,
  hasPendingCommit,
  isDiverged,
  previewChanges,
  commitLocal,
  commitAndPush
};
