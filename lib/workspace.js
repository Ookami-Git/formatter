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
 * Credentials are passed per command through `http.extraHeader`, so no token
 * is ever written to `.git/config` or to any file on the server.
 */

const WORKSPACE_ROOT = path.join(__dirname, '..', 'git-repos', 'ws');
const CLONE_TIMEOUT_MS = parseInt(process.env.GIT_TIMEOUT_MS || '120000', 10);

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

function runGit(args, { cwd, credentials, allowFailure = false } = {}) {
  const fullArgs = [...globalGitArgs(credentials), ...args];
  try {
    const output = execFileSync('git', fullArgs, {
      cwd,
      env: gitEnvironment(),
      encoding: 'utf8',
      timeout: CLONE_TIMEOUT_MS,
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
 * The remote is authoritative: local state is always discarded, since every
 * user change is committed and pushed straight away.
 */
function syncWorkBranch(dir, { repoUrl, sourceBranch, workBranch, credentials }) {
  runGit(['remote', 'set-url', 'origin', repoUrl], { cwd: dir, allowFailure: true });

  if (hasCommits(dir)) {
    runGit(['reset', '--hard'], { cwd: dir, allowFailure: true });
    runGit(['clean', '-fd'], { cwd: dir, allowFailure: true });
  }

  const workBranchExisted = remoteBranchExists(dir, workBranch, credentials);
  const branchToFetch = workBranchExisted ? workBranch : sourceBranch;

  const fetched = runGit(
    ['fetch', '--no-tags', '--depth', '1', 'origin', branchToFetch],
    { cwd: dir, credentials, allowFailure: true }
  );

  if (!fetched.ok) {
    // An empty repository has nothing to fetch; start the work branch from scratch.
    if (!hasCommits(dir)) {
      runGit(['checkout', '-B', workBranch], { cwd: dir, allowFailure: true });
      return { workBranchExisted: false, isEmptyRepo: true };
    }
    throw new Error(`Impossible de récupérer la branche « ${branchToFetch} » : ${fetched.stderr}`);
  }

  runGit(['checkout', '-B', workBranch, 'FETCH_HEAD'], { cwd: dir, credentials });
  return { workBranchExisted, isEmptyRepo: false };
}

/**
 * Open (creating or refreshing) the working copy for a project.
 * Serialized per workspace so concurrent users share one directory safely.
 */
async function open({ providerId, projectId, repoUrl, sourceBranch, workBranch, credentials }) {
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

    const state = syncWorkBranch(dir, { repoUrl, sourceBranch, workBranch, credentials });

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

function discardWorkingTree(workspace) {
  runGit(['checkout', '--', '.'], { cwd: workspace.dir, allowFailure: true });
  runGit(['clean', '-fd'], { cwd: workspace.dir, allowFailure: true });
}

/**
 * Write the candidate files, capture the diff, then restore the working tree.
 * Powers the "what am I about to push?" preview without creating a commit.
 */
async function previewChanges(workspace, files) {
  return withLock(workspace.key, async () => {
    try {
      writeFiles(workspace, files);
      const stat = runGit(['--no-pager', 'diff', '--stat'], { cwd: workspace.dir, allowFailure: true });
      const patch = runGit(['--no-pager', 'diff', '--no-color'], { cwd: workspace.dir, allowFailure: true });
      const untracked = runGit(['ls-files', '--others', '--exclude-standard'], { cwd: workspace.dir, allowFailure: true });

      return {
        stat: stat.stdout,
        patch: patch.stdout,
        newFiles: untracked.stdout ? untracked.stdout.split('\n').filter(Boolean) : [],
        hasChanges: !!(stat.stdout || untracked.stdout)
      };
    } finally {
      discardWorkingTree(workspace);
    }
  });
}

/**
 * Write, commit and push the work branch.
 * Refreshes from the remote first so a concurrent push from another user is
 * never silently dropped from history.
 */
async function commitAndPush(workspace, { files, message, author, credentials }) {
  return withLock(workspace.key, async () => {
    const { dir, workBranch, sourceBranch } = workspace;

    if (remoteBranchExists(dir, workBranch, credentials)) {
      const refreshed = runGit(
        ['fetch', '--no-tags', '--depth', '1', 'origin', workBranch],
        { cwd: dir, credentials, allowFailure: true }
      );
      if (refreshed.ok) {
        runGit(['reset', '--hard', 'FETCH_HEAD'], { cwd: dir, allowFailure: true });
      }
    }

    const written = writeFiles(workspace, files);
    if (written.length === 0) {
      throw new Error('Aucun fichier à écrire : vérifiez output.path dans .formatter.yml.');
    }

    written.forEach(file => runGit(['add', '--', file], { cwd: dir }));

    const staged = runGit(['diff', '--cached', '--quiet'], { cwd: dir, allowFailure: true });
    const hasChanges = !staged.ok;

    if (!hasChanges) {
      return {
        pushed: false,
        hasChanges: false,
        workBranch,
        sourceBranch,
        files: written
      };
    }

    const commitArgs = [
      '-c', `user.name=${author && author.name ? author.name : 'Dynamic Form Formatter'}`,
      '-c', `user.email=${author && author.email ? author.email : 'formatter@local'}`,
      'commit', '-m', message || 'chore(formatter): mise à jour de la configuration'
    ];
    runGit(commitArgs, { cwd: dir });

    const pushed = runGit(
      ['push', 'origin', `HEAD:refs/heads/${workBranch}`],
      { cwd: dir, credentials, allowFailure: true }
    );

    if (!pushed.ok) {
      throw new Error(`Push refusé par le serveur Git : ${pushed.stderr}`);
    }

    const commitSha = runGit(['rev-parse', '--short', 'HEAD'], { cwd: dir, allowFailure: true }).stdout;

    return {
      pushed: true,
      hasChanges: true,
      commit: commitSha,
      workBranch,
      sourceBranch,
      files: written
    };
  });
}

// Drop a working copy from disk (used by the "réinitialiser" action).
async function remove(workspace) {
  return withLock(workspace.key, async () => {
    fs.rmSync(workspace.dir, { recursive: true, force: true });
  });
}

module.exports = {
  WORKSPACE_ROOT,
  workspaceKey,
  open,
  readFile,
  writeFiles,
  previewChanges,
  commitAndPush,
  remove
};
