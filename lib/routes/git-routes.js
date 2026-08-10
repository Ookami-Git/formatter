const express = require('express');
const yaml = require('js-yaml');

const session = require('../session');
const oauth = require('../oauth');
const providersConfig = require('../providers-config');
const { getImplementation } = require('../git-providers');
const manifestLib = require('../manifest');
const publication = require('../publication');
const workspace = require('../workspace');
const realtime = require('../realtime');
const audit = require('../audit');
const { getConfigsList } = require('../configs');
const { redactSecrets } = require('../git-secrets');

/**
 * Git project layer: authentication, project browsing, workspace lifecycle
 * and real-time collaboration.
 *
 * Everything here runs on behalf of the connected user: the encrypted session
 * cookie carries their credentials, and no route ever falls back to a
 * server-owned token.
 */

const router = express.Router();

// Fenêtre pendant laquelle la même personne rouvrant le même projet ne produit
// pas une nouvelle ligne de journal : le temps d'une navigation ou de quelques
// rechargements, pas celui d'une séance de travail.
const OPEN_DEDUPE_MS = 15 * 60 * 1000;

router.use(session.attachSession);

// Une session ouverte par OAuth porte un jeton à durée courte : il est renouvelé
// ici, avant que la route ne s'en serve. Les routes de connexion en sont exclues,
// elles ouvrent justement la session dont il s'agirait de prolonger le jeton.
router.use((req, res, next) => {
  if (req.path.startsWith('/auth/oauth')) {
    // Ces deux réponses posent des cookies et portent un code à usage unique :
    // aucun cache intermédiaire n'a à les garder.
    res.setHeader('Cache-Control', 'no-store');
    return next();
  }
  if (req.path === '/auth/login') return next();
  oauth.refreshMiddleware(req, res, next);
});

function fail(res, status, error, code) {
  return res.status(status).json({ success: false, error, ...(code ? { code } : {}) });
}

// Resolve the provider requested by the client and make sure the current
// session was opened against that same forge.
function resolveProvider(req, res, providerId) {
  const provider = providersConfig.getProvider(providerId);
  if (!provider) {
    fail(res, 404, `Forge Git « ${providerId} » inconnue. Vérifiez GIT_PROVIDERS_JSON.`);
    return null;
  }
  if (!req.gitSession) {
    fail(res, 401, 'Session Git expirée ou absente. Veuillez vous reconnecter.', 'AUTH_REQUIRED');
    return null;
  }
  if (req.gitSession.provider !== provider.id) {
    fail(res, 401, `Votre session est ouverte sur une autre forge (« ${req.gitSession.provider} »). Reconnectez-vous.`, 'AUTH_REQUIRED');
    return null;
  }
  return provider;
}

function providerContext(provider, gitSession) {
  return {
    baseUrl: provider.baseUrl,
    ignoreSsl: provider.ignoreSsl,
    api: gitSession.api
  };
}

// Translate an upstream 401/403 into a re-login prompt rather than a raw error.
// Any other message is scrubbed first: a git failure carries the command line,
// and nothing credential-shaped may reach the log or the browser.
function handleProviderError(req, res, error, fallbackMessage) {
  if (error && (error.status === 401 || error.status === 403)) {
    return fail(res, 401, "Vos identifiants Git ont été refusés par la forge. Veuillez vous reconnecter.", 'AUTH_REQUIRED');
  }
  const gitSession = req.gitSession || {};
  const secrets = [
    gitSession.git && gitSession.git.secret,
    gitSession.api && gitSession.api.token
  ];
  const safeMessage = redactSecrets(error.message, secrets);
  console.error(`[Git] ${fallbackMessage}:`, safeMessage);
  return fail(res, 502, `${fallbackMessage} : ${safeMessage}`);
}

/* ------------------------------------------------------------------ *
 * Authentication
 * ------------------------------------------------------------------ */

router.get('/auth/session', (req, res) => {
  if (!req.gitSession) {
    return res.json({ success: true, authenticated: false });
  }
  res.json({
    success: true,
    authenticated: true,
    provider: req.gitSession.provider,
    user: req.gitSession.user,
    expiresAt: req.gitSession.exp
  });
});

router.post('/auth/login', async (req, res) => {
  const { providerId, mode, username, password, token } = req.body || {};

  const provider = providersConfig.getProvider(providerId);
  if (!provider) {
    return fail(res, 404, `Forge Git « ${providerId} » inconnue. Vérifiez la configuration côté administrateur.`);
  }

  const impl = getImplementation(provider.type);
  const authMode = mode === 'password' ? 'password' : 'token';

  try {
    let api;
    let gitCredentials;

    if (authMode === 'password') {
      if (!provider.allowPasswordLogin) {
        return fail(res, 400, "L'authentification par mot de passe est désactivée pour cette forge : utilisez un jeton d'accès personnel.");
      }
      if (!username || !password) {
        return fail(res, 400, 'Identifiant et mot de passe requis.');
      }

      let accessToken;
      try {
        accessToken = await impl.loginWithPassword(providerContext(provider, { api: null }), username, password);
      } catch (e) {
        // The password grant is disabled on most modern instances, and always
        // fails when 2FA is on: point the user at the PAT flow instead.
        return fail(res, 401, `Connexion par mot de passe refusée par la forge (${redactSecrets(e.message, [password])}). Cette méthode est souvent désactivée ou incompatible avec la double authentification : utilisez un jeton d'accès personnel.`);
      }

      api = { type: 'bearer', token: accessToken };
      gitCredentials = { username, secret: password };
    } else {
      if (!provider.allowTokenLogin) {
        return fail(res, 400, "La connexion par jeton personnel est désactivée pour cette forge : utilisez le bouton de connexion à la forge.");
      }
      if (!token) {
        return fail(res, 400, "Jeton d'accès personnel requis.");
      }
      api = { type: 'private', token };
      gitCredentials = { username: 'oauth2', secret: token };
    }

    const user = await impl.getCurrentUser(providerContext(provider, { api }));

    session.setSession(req, res, {
      provider: provider.id,
      user,
      api,
      git: gitCredentials
    });

    res.json({ success: true, authenticated: true, provider: provider.id, user });
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      return fail(res, 401, "Identifiants refusés par la forge Git. Vérifiez le jeton et ses habilitations (scope « api »).");
    }
    const safeMessage = redactSecrets(error.message, [token, password]);
    console.error('[Auth] Échec de connexion :', safeMessage);
    return fail(res, 502, `Connexion impossible à la forge Git : ${safeMessage}`);
  }
});

/**
 * Connexion déléguée à la forge : l'utilisateur part s'authentifier chez elle et
 * en revient connecté ici, sans avoir eu de jeton à créer.
 *
 * Ces deux routes sont des navigations du navigateur, pas des appels d'API :
 * elles répondent donc par une redirection ou par une page, et jamais en JSON.
 */
router.get('/auth/oauth/start', (req, res) => {
  const providerId = req.query.provider || req.query.providerId;
  const provider = providersConfig.getProvider(providerId);
  const returnTo = oauth.sanitizeReturnTo(req.query.returnTo);

  if (!provider) {
    return res.status(404).type('html').send(oauth.renderResultPage({
      ok: false,
      message: `La forge Git « ${providerId || '?'} » n'est pas déclarée sur ce serveur.`,
      returnTo
    }));
  }
  if (!provider.oauth) {
    return res.status(400).type('html').send(oauth.renderResultPage({
      ok: false,
      message: `Aucune application OAuth n'est déclarée pour « ${provider.name} » : connectez-vous avec un jeton d'accès personnel.`,
      returnTo
    }));
  }

  try {
    res.redirect(oauth.beginLogin(req, res, provider, returnTo));
  } catch (error) {
    console.error('[OAuth] Demande de connexion impossible :', redactSecrets(error.message));
    res.status(502).type('html').send(oauth.renderResultPage({
      ok: false,
      message: `Impossible de contacter « ${provider.name} » : ${redactSecrets(error.message)}`,
      returnTo
    }));
  }
});

router.get('/auth/oauth/callback', async (req, res) => {
  try {
    const { provider, user, returnTo } = await oauth.completeLogin(req, res);
    console.log(`[OAuth] Connexion de @${user.username} sur ${provider.id}.`);

    res.type('html').send(oauth.renderResultPage({
      ok: true,
      message: `Bienvenue @${user.username}. Retour à l'application…`,
      returnTo
    }));
  } catch (error) {
    const message = error instanceof oauth.OAuthError
      ? error.message
      : `Échange du code d'autorisation impossible : ${redactSecrets(error.message)}`;
    console.warn('[OAuth] Connexion abandonnée :', redactSecrets(error.message));

    res.status(error instanceof oauth.OAuthError ? 400 : 502).type('html').send(
      oauth.renderResultPage({ ok: false, message, returnTo: '/' })
    );
  }
});

router.post('/auth/logout', async (req, res) => {
  const closing = req.gitSession;
  session.clearSession(req, res);
  res.json({ success: true, authenticated: false });

  // Le cookie est déjà retiré : la révocation du jeton chez la forge est une
  // hygiène de fin de session, elle ne doit pas retarder la réponse.
  try {
    await oauth.revokeSession(closing);
  } catch (error) {
    console.warn('[OAuth] Révocation du jeton impossible :', redactSecrets(error.message));
  }
});

/* ------------------------------------------------------------------ *
 * Administrator-declared forges and entry points
 * ------------------------------------------------------------------ */

router.get('/git/providers', (req, res) => {
  res.json({
    success: true,
    providers: providersConfig.getPublicProviders(),
    workBranch: providersConfig.WORK_BRANCH,
    manifestPath: providersConfig.MANIFEST_PATH,
    ephemeralSessionKey: session.isUsingEphemeralKey()
  });
});

/**
 * Browse the hierarchy one level at a time.
 * Without `group`, returns the roots declared by the administrator.
 */
router.get('/git/tree', async (req, res) => {
  const provider = resolveProvider(req, res, req.query.provider);
  if (!provider) return;

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);

  try {
    if (req.query.group) {
      const children = await impl.getGroupChildren(ctx, req.query.group);
      return res.json({ success: true, nodes: children });
    }

    // Resolve every declared root; an unreachable one is reported inline so an
    // administrator can spot a wrong id without reading the server logs.
    const nodes = await Promise.all(provider.roots.map(async root => {
      try {
        return root.type === 'group'
          ? await impl.getGroup(ctx, root.id)
          : await impl.getProject(ctx, root.id);
      } catch (e) {
        return {
          kind: root.type,
          id: String(root.id),
          name: root.name || String(root.id),
          label: root.name || String(root.id),
          unreachable: true,
          error: e.status === 404
            ? 'Introuvable ou non autorisé avec vos droits.'
            : redactSecrets(e.message, [req.gitSession.api && req.gitSession.api.token])
        };
      }
    }));

    res.json({ success: true, nodes });
  } catch (error) {
    handleProviderError(req, res, error, "Lecture de l'arborescence impossible");
  }
});

router.get('/git/search', async (req, res) => {
  const provider = resolveProvider(req, res, req.query.provider);
  if (!provider) return;

  const query = String(req.query.q || '').trim();
  if (query.length < 2) {
    return res.json({ success: true, nodes: [] });
  }

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);
  const groupRoots = provider.roots.filter(root => root.type === 'group');

  try {
    const perRoot = await Promise.all(groupRoots.map(async root => {
      try {
        return await impl.searchProjects(ctx, root.id, query);
      } catch (e) {
        return [];
      }
    }));

    // Projects declared individually are matched locally.
    const projectRoots = await Promise.all(provider.roots
      .filter(root => root.type === 'project')
      .map(async root => {
        try {
          const project = await impl.getProject(ctx, root.id);
          const haystack = `${project.label} ${project.path}`.toLowerCase();
          return haystack.includes(query.toLowerCase()) ? [project] : [];
        } catch (e) {
          return [];
        }
      }));

    const deduped = new Map();
    [...perRoot, ...projectRoots].flat().forEach(project => deduped.set(project.id, project));

    res.json({ success: true, nodes: [...deduped.values()].slice(0, 100) });
  } catch (error) {
    handleProviderError(req, res, error, 'Recherche impossible');
  }
});

router.get('/git/branches', async (req, res) => {
  const provider = resolveProvider(req, res, req.query.provider);
  if (!provider) return;

  const projectId = req.query.project;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);

  try {
    const [project, branches] = await Promise.all([
      impl.getProject(ctx, projectId),
      impl.getBranches(ctx, projectId)
    ]);

    // Never propose the work branch as a source: it is the destination.
    const workBranch = provider.workBranch;
    res.json({
      success: true,
      project,
      defaultBranch: project.defaultBranch,
      branches: branches.filter(branch => branch.name !== workBranch)
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Lecture des branches impossible');
  }
});

/* ------------------------------------------------------------------ *
 * Project workspace
 * ------------------------------------------------------------------ */

function availableConfigs() {
  return getConfigsList().map(config => ({
    id: config.id,
    name: config.name,
    sourceType: config.sourceType,
    supportsRef: config.sourceType === 'git'
  }));
}

function readManifestFromWorkspace(ws, defaultWorkBranch) {
  const raw = workspace.readFile(ws, providersConfig.MANIFEST_PATH);
  if (raw === null) return { exists: false };

  const configIds = availableConfigs().map(config => config.id);
  const { manifest, errors } = manifestLib.parse(raw, {
    availableConfigIds: configIds,
    defaultWorkBranch,
    // Un manifeste écrit avant l'apparition de git.sourceBranch décrit tout de
    // même la base réellement utilisée.
    defaultSourceBranch: ws.sourceBranch
  });
  return { exists: true, manifest, errors };
}

/**
 * Read the manifest published on the work branch, without cloning.
 * It is the shared truth about a project already being worked on — above all
 * its base branch, so two users never open the same work branch from two
 * different sources.
 */
async function readPublishedManifest(impl, ctx, projectId, workBranch) {
  try {
    const raw = await impl.getFileContent(ctx, projectId, providersConfig.MANIFEST_PATH, workBranch);
    if (!raw) return null;
    const { manifest } = manifestLib.parse(raw, { defaultWorkBranch: workBranch });
    return manifest;
  } catch (e) {
    // Branche absente, fichier illisible : le projet est simplement traité
    // comme pas encore engagé.
    return null;
  }
}

// Load previously saved form values, honouring the legacy file name.
function readSavedValues(ws, manifest) {
  for (const candidate of manifestLib.stateCandidates(manifest)) {
    const raw = workspace.readFile(ws, candidate);
    if (raw === null) continue;
    try {
      const parsed = yaml.load(raw);
      if (parsed && typeof parsed === 'object') {
        return { values: parsed, from: candidate };
      }
    } catch (e) {
      console.warn(`[Workspace] Valeurs illisibles dans ${candidate}: ${e.message}`);
    }
  }
  return { values: null, from: null };
}

/**
 * Which branch is this project actually based on?
 *
 * A project already engaged imposes its own base, so opening it never asks
 * anything and everyone works from the same branch: the manifest published on
 * the work branch wins, then an unpublished local preparation, and only then
 * what the client asked for. A resync is the one operation allowed to change it.
 */
async function resolveSourceBranch(impl, ctx, provider, project, requested, { resync = false } = {}) {
  if (resync) return requested;

  const local = workspace.findLocal({ providerId: provider.id, projectId: project.id });

  // Resynchronisation pas encore publiée : le manifeste de la forge décrit encore
  // l'ancienne base, mais la copie de travail commune est déjà repartie de la
  // nouvelle. La suivre est la seule manière de ne pas l'annuler à la requête
  // suivante — aperçu des modifications, publication, ou rechargement d'un
  // participant averti de la resynchronisation.
  const resynced = local.find(entry => entry.divergedFrom === provider.workBranch);
  if (resynced && resynced.sourceBranch) return resynced.sourceBranch;

  const published = await readPublishedManifest(impl, ctx, project.id, provider.workBranch);
  if (published && published.git.sourceBranch) return published.git.sourceBranch;

  const pendingLocal = local.find(entry => entry.pendingBranch === provider.workBranch);
  if (pendingLocal && pendingLocal.sourceBranch) return pendingLocal.sourceBranch;

  // Manifeste écrit avant que la base y soit inscrite : la copie de travail
  // déjà ouverte ici sait encore sur quoi le projet est basé.
  if (published && local[0] && local[0].sourceBranch) return local[0].sourceBranch;

  return requested || project.defaultBranch;
}

async function openWorkspaceForRequest(provider, gitSession, projectId, sourceBranch, options = {}) {
  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, gitSession);
  const project = await impl.getProject(ctx, projectId);

  // Le salon temps réel ne connaît que l'identifiant du projet : c'est ici, où
  // le chemin est résolu, que le journal apprend comment le nommer.
  audit.rememberProject(provider.id, project);

  const branch = await resolveSourceBranch(impl, ctx, provider, project, sourceBranch, options);
  if (!branch) {
    throw new Error("Impossible de déterminer la branche source : le dépôt semble vide.");
  }

  const ws = await workspace.open({
    providerId: provider.id,
    projectId: project.id,
    repoUrl: project.repoUrl,
    sourceBranch: branch,
    workBranch: provider.workBranch,
    credentials: gitSession.git,
    resync: !!options.resync
  });

  // La base a changé : les copies restées sur l'ancienne branche source
  // répondraient encore « projet en cours » avec une base périmée.
  if (options.resync) {
    await workspace.pruneOtherCopies({ providerId: provider.id, projectId: project.id }, ws.key);
  }

  return { impl, ctx, project, ws, sourceBranch: branch };
}

// Réponse commune à l'ouverture et à la resynchronisation : tout ce dont le
// formulaire a besoin pour se peupler.
function openedProjectPayload(provider, project, ws, sourceBranch, manifestState) {
  const manifest = manifestState.manifest;
  const { values, from } = readSavedValues(ws, manifest);

  // Le contenu déjà présent dans le dépôt, fichier par fichier. Sans fichier
  // d'état, c'est de là que le formulaire repart — pour autant que la sortie
  // n'applique aucun gabarit, un fichier transformé ne se relisant pas.
  const outputFiles = manifest.outputs.map(output => ({
    id: output.id,
    path: output.path,
    format: output.format,
    content: workspace.readFile(ws, output.path)
  }));
  const primary = outputFiles[0] || null;

  return {
    success: true,
    needsSetup: false,
    project,
    sourceBranch,
    workBranch: manifest.git.workBranch || provider.workBranch,
    workBranchExisted: ws.workBranchExisted,
    // Un `.formatter.yml` préparé par l'assistant — ou réécrit depuis la fenêtre
    // des paramètres — attend encore d'être publié.
    pendingCommit: workspace.hasPendingCommit(ws),
    // Branche de travail reconstruite sur une autre base : la publication
    // remplacera la version publiée.
    diverged: workspace.isDiverged(ws),
    manifest,
    manifestErrors: manifestState.errors,
    values,
    valuesFrom: from,
    outputFiles,
    outputContent: primary ? primary.content : null,
    outputExists: !!primary && primary.content !== null,
    availableConfigs: availableConfigs()
  };
}

/**
 * Open a project: refresh the working copy, read `.formatter.yml` and hand
 * back everything the form needs — or tell the client to run the setup wizard.
 */
router.post('/git/open', async (req, res) => {
  const { project: projectId, sourceBranch } = req.body || {};
  const provider = resolveProvider(req, res, (req.body || {}).provider);
  if (!provider) return;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  try {
    const { project, ws, sourceBranch: branch } = await openWorkspaceForRequest(
      provider, req.gitSession, projectId, sourceBranch
    );

    const manifestState = readManifestFromWorkspace(ws, provider.workBranch);

    if (!manifestState.exists) {
      return res.json({
        success: true,
        needsSetup: true,
        project,
        sourceBranch: branch,
        workBranch: provider.workBranch,
        manifestPath: providersConfig.MANIFEST_PATH,
        availableConfigs: availableConfigs()
      });
    }

    // Arrivée de quelqu'un sur le projet. Dédupliquée : recharger la page le
    // rouvre, et rafraîchir trois fois n'est pas arriver trois fois.
    audit.record({
      action: 'project.open',
      user: req.gitSession.user,
      providerId: provider.id,
      project,
      detail: { sourceBranch: branch, workBranch: provider.workBranch },
      dedupe: {
        key: `open:${provider.id}:${project.id}:${req.gitSession.user.username}`,
        ms: OPEN_DEDUPE_MS
      }
    });

    res.json(openedProjectPayload(provider, project, ws, branch, manifestState));
  } catch (error) {
    handleProviderError(req, res, error, "Ouverture du projet impossible");
  }
});

/**
 * Is this project already being worked on, and on which branch?
 * Answers without cloning, so the client can open an engaged project straight
 * away instead of asking for a source branch it does not get to choose.
 */
router.get('/git/project-state', async (req, res) => {
  const provider = resolveProvider(req, res, req.query.provider);
  if (!provider) return;

  const projectId = req.query.project;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);

  try {
    const project = await impl.getProject(ctx, projectId);
    const published = await readPublishedManifest(impl, ctx, project.id, provider.workBranch);

    const local = workspace.findLocal({ providerId: provider.id, projectId: project.id });
    const pendingLocal = local.find(entry => entry.pendingBranch === provider.workBranch) || null;

    const sourceBranch = (published && published.git.sourceBranch)
      || (pendingLocal && pendingLocal.sourceBranch)
      || (published && local[0] && local[0].sourceBranch)
      || project.defaultBranch
      || null;

    res.json({
      success: true,
      project,
      workBranch: provider.workBranch,
      // Travail engagé : manifeste publié sur la branche de travail, ou
      // préparé localement et pas encore publié. Dans les deux cas la base est
      // déjà décidée : aucune question à poser.
      inProgress: !!published || !!pendingLocal,
      published: !!published,
      pendingCommit: !!pendingLocal,
      sourceBranch,
      defaultBranch: project.defaultBranch || null
    });
  } catch (error) {
    handleProviderError(req, res, error, "Lecture de l'état du projet impossible");
  }
});

/**
 * Rebuild the work branch on another source branch.
 * The manifest follows — with its recorded base updated — because it lives on
 * the work branch and would otherwise be lost by the rebuild. Nothing is sent
 * to the forge: the replacement happens at the next publication, on request.
 */
router.post('/git/resync', async (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;

  const projectId = body.project;
  const sourceBranch = body.sourceBranch ? String(body.sourceBranch).trim() : '';
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');
  if (!sourceBranch) return fail(res, 400, 'Paramètre « sourceBranch » requis.');
  if (sourceBranch === provider.workBranch) {
    return fail(res, 400, `« ${sourceBranch} » est la branche de travail : choisissez une branche source.`);
  }

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);

  try {
    // La branche doit exister sur la forge : accepter un nom quelconque ferait
    // repartir la copie locale sur une base que personne d'autre ne voit.
    const branches = await impl.getBranches(ctx, projectId);
    if (!branches.some(branch => branch.name === sourceBranch)) {
      return fail(res, 400, `La branche « ${sourceBranch} » n'existe pas sur la forge.`);
    }

    // Lu avant la reconstruction : le manifeste vit sur la branche de travail,
    // pas forcément sur la nouvelle branche source.
    const published = await readPublishedManifest(impl, ctx, projectId, provider.workBranch);

    const { project, ws } = await openWorkspaceForRequest(
      provider, req.gitSession, projectId, sourceBranch, { resync: true }
    );

    const fromSource = readManifestFromWorkspace(ws, provider.workBranch);
    const base = published || (fromSource.exists ? fromSource.manifest : null);

    if (!base) {
      return res.json({
        success: true,
        needsSetup: true,
        project,
        sourceBranch,
        workBranch: provider.workBranch,
        manifestPath: providersConfig.MANIFEST_PATH,
        availableConfigs: availableConfigs()
      });
    }

    const normalized = manifestLib.applyDefaults(
      { ...base, git: { ...base.git, sourceBranch } },
      { defaultWorkBranch: provider.workBranch }
    );

    const user = req.gitSession.user;
    await workspace.commitLocal(ws, {
      files: [{ path: providersConfig.MANIFEST_PATH, content: manifestLib.dump(normalized) }],
      message: `chore(formatter): resynchronisation depuis ${sourceBranch}`,
      author: { name: user.name, email: user.email || `${user.username}@users.noreply` }
    });

    const manifestState = readManifestFromWorkspace(ws, provider.workBranch);

    // La copie de travail est commune : les autres participants éditent désormais
    // une base qui n'existe plus. Ils rechargent leur formulaire sur l'annonce,
    // au lieu d'avoir à s'en apercevoir et à rafraîchir la page.
    const notified = realtime.notifyResync({
      providerId: provider.id,
      projectId: project.id,
      workBranch: provider.workBranch,
      user,
      sourceBranch,
      exceptClientId: body.clientId ? String(body.clientId) : null
    });

    console.log(
      `[Workspace] Projet ${project.id} resynchronisé depuis ${sourceBranch} par ${user.username}`
      + ` (${notified} participant(s) averti(s)).`
    );

    audit.record({
      action: 'project.resync',
      user,
      providerId: provider.id,
      project,
      target: providersConfig.MANIFEST_PATH,
      from: (base.git && base.git.sourceBranch) || null,
      to: sourceBranch,
      detail: { workBranch: provider.workBranch, notified }
    });

    res.json({
      ...openedProjectPayload(provider, project, ws, sourceBranch, manifestState),
      resynced: true,
      notified
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Resynchronisation impossible');
  }
});

/**
 * Delete the server-side working copy of a project.
 *
 * A maintenance and last-resort action: it frees the disk, and it is the way out
 * of a copy nobody wants any more — an unpublished `.formatter.yml` prepared on
 * the wrong base, values that must go back to what the branch says. Nothing is
 * sent to the forge and nothing there is touched: the next open clones again.
 *
 * The copy is shared, so the deletion is too: the shared draft is dropped and
 * every other participant is told to close the project rather than keep editing
 * a copy that no longer exists.
 */
router.post('/git/workspace/delete', async (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;

  const projectId = body.project;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, req.gitSession);

  try {
    // Le projet est résolu sur la forge avant toute suppression : la copie de
    // travail est commune à tous ses utilisateurs, et seul quelqu'un qui a
    // réellement accès au projet a le droit de la jeter.
    const project = await impl.getProject(ctx, projectId);

    const removed = await workspace.removeAll({ providerId: provider.id, projectId: project.id });

    const notified = realtime.resetRoom({
      providerId: provider.id,
      projectId: project.id,
      workBranch: provider.workBranch,
      user: req.gitSession.user,
      exceptClientId: body.clientId ? String(body.clientId) : null
    });

    console.log(
      `[Workspace] Copie locale du projet ${project.id} supprimée par ${req.gitSession.user.username}`
      + ` (${removed.length} répertoire(s), ${notified} participant(s) averti(s)).`
    );

    audit.record({
      action: 'project.workspace.delete',
      user: req.gitSession.user,
      providerId: provider.id,
      project,
      detail: { workBranch: provider.workBranch, removed: removed.length, notified }
    });

    res.json({
      success: true,
      project,
      workBranch: provider.workBranch,
      removed: removed.length,
      notified
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Suppression de la copie locale impossible');
  }
});

/**
 * First-time setup: prepare a `.formatter.yml` on the work branch.
 * The commit stays in the server-side working copy — rien n'est envoyé sur la
 * forge tant que l'utilisateur n'a pas publié, et la branche de travail n'est
 * donc créée qu'à la première publication.
 */
router.post('/git/setup', async (req, res) => {
  const { project: projectId, sourceBranch, manifest: submitted } = req.body || {};
  const provider = resolveProvider(req, res, (req.body || {}).provider);
  if (!provider) return;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');
  if (!submitted || typeof submitted !== 'object') return fail(res, 400, 'Manifeste manquant.');

  let normalized;
  try {
    normalized = manifestLib.applyDefaults(submitted, { defaultWorkBranch: provider.workBranch });
  } catch (error) {
    return fail(res, 400, error.message);
  }

  const errors = manifestLib.validate(normalized, {
    availableConfigIds: availableConfigs().map(config => config.id)
  });
  if (errors.length > 0) {
    return fail(res, 400, errors.join(' '));
  }

  try {
    const { project, ws, sourceBranch: branch } = await openWorkspaceForRequest(
      provider, req.gitSession, projectId, sourceBranch
    );

    // La base réellement utilisée est inscrite dans le manifeste : c'est elle
    // qui rouvrira le projet sans question, pour tous les utilisateurs.
    const withBranch = manifestLib.applyDefaults(normalized, {
      defaultWorkBranch: provider.workBranch,
      defaultSourceBranch: branch
    });

    const result = await workspace.commitLocal(ws, {
      files: [{ path: providersConfig.MANIFEST_PATH, content: manifestLib.dump(withBranch) }],
      message: `chore(formatter): initialisation de ${providersConfig.MANIFEST_PATH}`,
      author: { name: req.gitSession.user.name, email: req.gitSession.user.email || `${req.gitSession.user.username}@users.noreply` }
    });

    audit.record({
      action: 'project.setup',
      user: req.gitSession.user,
      providerId: provider.id,
      project,
      target: providersConfig.MANIFEST_PATH,
      detail: {
        config: withBranch.config.id,
        ref: withBranch.config.ref || null,
        sourceBranch: branch,
        workBranch: ws.workBranch,
        outputs: withBranch.outputs.map(output => output.path)
      }
    });

    res.json({
      success: true,
      project,
      sourceBranch: branch,
      workBranch: ws.workBranch,
      manifest: withBranch,
      // Préparé localement : aucun push, la forge est inchangée à ce stade.
      pushed: false,
      pending: result.pending,
      commit: result.commit || null
    });
  } catch (error) {
    handleProviderError(req, res, error, "Initialisation du projet impossible");
  }
});

/**
 * Les paramètres que l'interface laisse modifier, posés sur le manifeste en
 * place. Tout ce que la fenêtre n'expose pas — branches, message de commit,
 * chemin d'état choisi à la main — est conservé tel quel : modifier le fichier
 * généré ne doit pas effacer ce que quelqu'un a réglé à la main dans le dépôt.
 */
function mergeSettings(current, submitted, { workBranch, sourceBranch }) {
  const config = submitted.config && typeof submitted.config === 'object' ? submitted.config : {};

  // Un schéma qui déclare ses sorties décide seul des fichiers : la fenêtre ne
  // les propose pas, et n'en envoie donc aucun. Le relevé en place est conservé
  // — la prochaine publication le remettra à jour.
  const outputs = Array.isArray(submitted.outputs) && submitted.outputs.length > 0
    ? submitted.outputs
    : current.outputs;

  // Un état rangé à côté du fichier généré — comme le faisaient les versions
  // précédentes — suit ce fichier quand il se déplace. Un chemin choisi
  // autrement reste où il est.
  const previous = manifestLib.primaryOutput(current);
  const next = manifestLib.applyDefaults({ outputs }).outputs[0] || null;
  const moved = previous && next && previous.path !== next.path;
  const stateWasBeside = previous && current.state.path === manifestLib.statePathNextTo(previous.path);
  const statePath = (moved && stateWasBeside) ? '' : current.state.path;

  return manifestLib.applyDefaults({
    // Le fichier réécrit est un manifeste de la version que cette instance
    // connaît : l'annoncer autrement le rendrait illisible pour elle-même.
    version: manifestLib.MANIFEST_VERSION,
    config: { id: config.id, ref: config.ref },
    outputs,
    state: { path: statePath },
    git: current.git
  }, { defaultWorkBranch: workBranch, defaultSourceBranch: sourceBranch });
}

/**
 * Déplacement du fichier généré et des valeurs saisies après un changement de
 * chemin : le contenu déjà présent est réécrit à sa nouvelle place et l'ancienne
 * est retirée du dépôt. Sans cela le projet garderait un fichier orphelin, que
 * plus rien ne mettrait à jour.
 */
function planSettingsMoves(ws, current, next) {
  const files = [];
  const removals = [];

  // Les fichiers générés sont appariés par identifiant : c'est la clé stable
  // d'une sortie, son chemin étant précisément ce qui change ici.
  const destinations = new Map(next.outputs.map(output => [output.id, output.path]));
  const moves = current.outputs
    .filter(output => destinations.has(output.id))
    .map(output => ({ from: output.path, to: destinations.get(output.id) }));

  [...moves, { from: current.state.path, to: next.state.path }].forEach(({ from, to }) => {
    if (!from || !to || from === to) return;
    const content = workspace.readFile(ws, from);
    removals.push(from);
    if (content !== null) files.push({ path: to, content });
  });

  return { files, removals };
}

/**
 * Modifier les paramètres d'un projet déjà initialisé.
 *
 * Même contrat que l'assistant : le `.formatter.yml` réécrit est commité dans la
 * copie de travail du serveur et ne part sur la forge qu'à la publication
 * suivante — y compris quand la branche de travail existe déjà, la copie locale
 * la prolongeant alors d'un commit.
 */
router.post('/git/settings', async (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;

  const projectId = body.project;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');
  if (!body.manifest || typeof body.manifest !== 'object') return fail(res, 400, 'Manifeste manquant.');

  try {
    const { project, ws, sourceBranch: branch } = await openWorkspaceForRequest(
      provider, req.gitSession, projectId, body.sourceBranch
    );

    const current = readManifestFromWorkspace(ws, provider.workBranch);
    if (!current.exists) {
      // Le manifeste a disparu entre-temps : il n'y a rien à modifier, c'est une
      // initialisation. L'assistant reprend la main côté client.
      return res.json({
        success: true,
        needsSetup: true,
        project,
        sourceBranch: branch,
        workBranch: provider.workBranch,
        manifestPath: providersConfig.MANIFEST_PATH,
        availableConfigs: availableConfigs()
      });
    }

    let next;
    try {
      next = mergeSettings(current.manifest, body.manifest, {
        workBranch: provider.workBranch,
        sourceBranch: branch
      });
    } catch (error) {
      return fail(res, 400, error.message);
    }

    const errors = manifestLib.validate(next, {
      availableConfigIds: availableConfigs().map(config => config.id)
    });
    if (errors.length > 0) {
      return fail(res, 400, errors.join(' '));
    }

    const moves = planSettingsMoves(ws, current.manifest, next);

    const user = req.gitSession.user;
    const result = await workspace.commitLocal(ws, {
      files: [
        { path: providersConfig.MANIFEST_PATH, content: manifestLib.dump(next) },
        ...moves.files
      ],
      removals: moves.removals,
      message: 'chore(formatter): mise à jour des paramètres du projet',
      author: { name: user.name, email: user.email || `${user.username}@users.noreply` }
    });

    // Rien n'a été commité quand les paramètres soumis étaient identiques : il
    // n'y a alors aucune modification à relater.
    if (result.committed) {
      const diff = audit.diffDocuments(current.manifest, next);
      audit.record({
        action: 'project.settings',
        user,
        providerId: provider.id,
        project,
        target: providersConfig.MANIFEST_PATH,
        changes: diff.changes,
        detail: {
          total: diff.total,
          truncated: diff.truncated,
          ...(moves.removals.length > 0 ? { movedFrom: moves.removals } : {})
        }
      });
    }

    res.json({
      success: true,
      project,
      sourceBranch: branch,
      workBranch: ws.workBranch,
      manifest: next,
      // Faux quand les paramètres soumis étaient identiques : rien n'a été commité.
      changed: result.committed,
      movedFrom: result.removed,
      // Préparé localement : aucun push, la forge est inchangée à ce stade.
      pushed: false,
      pending: result.pending,
      commit: result.commit || null
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Mise à jour des paramètres impossible');
  }
});

// Fichiers d'une publication : ce qu'elle écrit, ce qu'elle retire, et le relevé
// qu'elle laisse dans `.formatter.yml` (cf. lib/publication.js).
function planPublication(manifest, requested, values) {
  return publication.planPublication(manifest, requested, values, providersConfig.MANIFEST_PATH);
}

/**
 * Diff preview: what the push would change, without committing anything.
 */
router.post('/git/diff', async (req, res) => {
  const { project: projectId, sourceBranch, files: requested, values } = req.body || {};
  const provider = resolveProvider(req, res, (req.body || {}).provider);
  if (!provider) return;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  try {
    const { ws } = await openWorkspaceForRequest(provider, req.gitSession, projectId, sourceBranch);

    const manifestState = readManifestFromWorkspace(ws, provider.workBranch);
    if (!manifestState.exists) {
      return fail(res, 409, `Projet non initialisé : ${providersConfig.MANIFEST_PATH} est absent.`);
    }

    let plan;
    try {
      plan = planPublication(manifestState.manifest, requested, values);
    } catch (error) {
      if (error.code === 'BAD_REQUEST') return fail(res, 400, error.message);
      throw error;
    }

    const preview = await workspace.previewChanges(ws, plan.files, plan.removals);

    // Le manifeste préparé par l'assistant, ou modifié depuis la fenêtre des
    // paramètres, n'apparaît pas dans le diff (il est déjà commité localement)
    // mais reste à publier : la publication a donc bien quelque chose à faire,
    // même si le formulaire n'a rien changé.
    const pendingCommit = workspace.hasPendingCommit(ws);
    // Après une resynchronisation, la branche publiée n'est plus un ancêtre :
    // publier la remplacera, et le client doit le dire avant de confirmer.
    const diverged = workspace.isDiverged(ws);

    res.json({
      success: true,
      ...preview,
      hasChanges: preview.hasChanges || pendingCommit || diverged,
      pendingCommit,
      diverged,
      // Les fichiers concernés, tels que le serveur les a retenus : ce que
      // l'aperçu annonce est exactement ce que la publication écrira.
      outputs: plan.outputs.map(file => ({ id: file.id, path: file.path, format: file.format })),
      removals: plan.removals,
      manifestUpdated: plan.manifestChanged,
      sourceBranch: ws.sourceBranch
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Calcul des modifications impossible');
  }
});

/**
 * Publish: commit and push the work branch, then hand back the merge request URL.
 */
router.post('/git/push', async (req, res) => {
  const { project: projectId, sourceBranch, files: requested, values, message, force } = req.body || {};
  const provider = resolveProvider(req, res, (req.body || {}).provider);
  if (!provider) return;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  try {
    const { impl, project, ws, sourceBranch: branch } = await openWorkspaceForRequest(
      provider, req.gitSession, projectId, sourceBranch
    );

    const manifestState = readManifestFromWorkspace(ws, provider.workBranch);
    if (!manifestState.exists) {
      return fail(res, 409, `Projet non initialisé : ${providersConfig.MANIFEST_PATH} est absent.`);
    }

    const manifest = manifestState.manifest;

    let plan;
    try {
      plan = planPublication(manifest, requested, values);
    } catch (error) {
      if (error.code === 'BAD_REQUEST') return fail(res, 400, error.message);
      throw error;
    }
    if (plan.outputs.length === 0) {
      return fail(res, 400, 'Aucun fichier à publier : le schéma n’a produit aucune sortie.');
    }

    const user = req.gitSession.user;
    const result = await workspace.commitAndPush(ws, {
      files: plan.files,
      removals: plan.removals,
      message: message || manifest.git.commitMessage,
      author: { name: user.name, email: user.email || `${user.username}@users.noreply` },
      credentials: req.gitSession.git,
      // Remplacement de la branche de travail après resynchronisation :
      // uniquement sur demande explicite de l'utilisateur.
      force: force === true
    });

    const mergeRequestUrl = impl.buildMergeRequestUrl(project, branch, ws.workBranch);

    if (result.pushed) {
      realtime.notifyPush({
        providerId: provider.id,
        projectId: project.id,
        workBranch: ws.workBranch,
        user,
        commit: result.commit,
        mergeRequestUrl
      });

      audit.record({
        action: 'git.push',
        user,
        providerId: provider.id,
        project,
        target: ws.workBranch,
        detail: {
          commit: result.commit || null,
          message: message || manifest.git.commitMessage,
          sourceBranch: branch,
          files: result.files || [],
          removed: result.removed || [],
          replaced: !!result.workBranchReplaced,
          created: !!result.workBranchCreated
        }
      });
    }

    res.json({
      success: true,
      pushed: result.pushed,
      hasChanges: result.hasChanges,
      workBranchCreated: !!result.workBranchCreated,
      workBranchReplaced: !!result.workBranchReplaced,
      commit: result.commit || null,
      files: result.files,
      removed: result.removed || [],
      workBranch: ws.workBranch,
      sourceBranch: branch,
      mergeRequestUrl,
      projectUrl: project.webUrl
    });
  } catch (error) {
    // Le remplacement d'une branche de travail publiée n'est pas une panne :
    // c'est une confirmation manquante.
    if (error.code === 'FORCE_REQUIRED') {
      return fail(res, 409, error.message, 'FORCE_REQUIRED');
    }
    handleProviderError(req, res, error, 'Publication impossible');
  }
});

/* ------------------------------------------------------------------ *
 * Journal des modifications
 * ------------------------------------------------------------------ */

/**
 * Ce qui a été modifié, et par qui.
 *
 * Avec `provider` et `project`, l'activité de ce seul projet ; sans eux, tout ce
 * que le serveur a enregistré — la seule vue où apparaissent les connexions, qui
 * ne se rattachent à aucun projet.
 *
 * Une session est exigée : le journal porte les valeurs saisies dans les
 * formulaires, il n'est pas plus public qu'elles.
 */
router.get('/audit', session.requireSession, async (req, res) => {
  try {
    const { entries, complete } = await audit.read({
      providerId: req.query.provider || null,
      projectId: req.query.project || null,
      limit: req.query.limit
    });

    res.json({
      success: true,
      entries,
      // Faux quand la lecture a été bornée : le panneau le dit plutôt que de
      // laisser croire que le projet n'a pas d'histoire plus ancienne.
      complete,
      enabled: audit.ENABLED,
      retentionDays: audit.RETENTION_DAYS
    });
  } catch (error) {
    console.error('[Audit] Lecture du journal impossible :', error.message);
    return fail(res, 500, `Lecture du journal impossible : ${error.message}`);
  }
});

/* ------------------------------------------------------------------ *
 * Real-time collaboration
 * ------------------------------------------------------------------ */

router.get('/rt/events', (req, res) => {
  const provider = resolveProvider(req, res, req.query.provider);
  if (!provider) return;

  const projectId = req.query.project;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  realtime.join({
    req,
    res,
    providerId: provider.id,
    projectId: String(projectId),
    workBranch: req.query.workBranch || provider.workBranch,
    user: req.gitSession.user
  });
});

router.post('/rt/lock', (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;
  if (!body.project || !body.clientId || !body.field) {
    return fail(res, 400, 'Paramètres « project », « clientId » et « field » requis.');
  }

  const result = realtime.lockField({
    providerId: provider.id,
    projectId: String(body.project),
    workBranch: body.workBranch || provider.workBranch,
    clientId: body.clientId,
    field: body.field
  });

  res.json({ success: result.ok, ...result });
});

router.post('/rt/unlock', (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;
  if (!body.project || !body.clientId || !body.field) {
    return fail(res, 400, 'Paramètres « project », « clientId » et « field » requis.');
  }

  const result = realtime.unlockField({
    providerId: provider.id,
    projectId: String(body.project),
    workBranch: body.workBranch || provider.workBranch,
    clientId: body.clientId,
    field: body.field,
    value: body.value,
    hasValue: Object.prototype.hasOwnProperty.call(body, 'value'),
    // Portée du document où fusionner la valeur : les clés de verrou d'un schéma
    // multi-documents sont préfixées par la leur.
    scope: body.scope ? String(body.scope).slice(0, 64) : 'main'
  });

  res.json({ success: result.ok, ...result });
});

// Valeur d'un champ diffusée hors du protocole de verrou : une case à cocher est
// un changement instantané, qui n'ouvre aucune session d'édition à protéger.
router.post('/rt/value', (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;
  if (!body.project || !body.clientId || !body.field) {
    return fail(res, 400, 'Paramètres « project », « clientId » et « field » requis.');
  }
  if (!Object.prototype.hasOwnProperty.call(body, 'value')) {
    return fail(res, 400, 'Paramètre « value » requis.');
  }

  const result = realtime.setFieldValue({
    providerId: provider.id,
    projectId: String(body.project),
    workBranch: body.workBranch || provider.workBranch,
    clientId: body.clientId,
    field: body.field,
    value: body.value,
    scope: body.scope ? String(body.scope).slice(0, 64) : 'main'
  });

  res.json({ success: result.ok, ...result });
});

// Brouillon partagé : le document complet, publié à chaque changement de
// structure (élément ajouté, supprimé, renommé) que les verrous de champ ne
// savent pas exprimer.
router.post('/rt/document', (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;
  if (!body.project || !body.clientId) {
    return fail(res, 400, 'Paramètres « project » et « clientId » requis.');
  }
  if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
    return fail(res, 400, 'Paramètre « values » requis (objet).');
  }

  const result = realtime.setDocument({
    providerId: provider.id,
    projectId: String(body.project),
    workBranch: body.workBranch || provider.workBranch,
    clientId: body.clientId,
    scope: body.scope ? String(body.scope).slice(0, 64) : 'main',
    values: body.values
  });

  res.json({ success: result.ok, ...result });
});

/**
 * Un participant vient de recharger le schéma depuis son dépôt.
 *
 * Le clone du dépôt de schémas est commun au serveur : le rafraîchir met à jour
 * la structure de tout le monde, mais seul son auteur la voyait — les autres
 * gardaient l'ancienne jusqu'à recharger leur page. Le salon leur dit de
 * reconstruire leur formulaire, comme après une resynchronisation.
 *
 * Rien n'est lu ni écrit ici : le rechargement a déjà eu lieu (`/api/config`),
 * cette route ne fait que le porter au salon.
 */
router.post('/rt/schema-reload', (req, res) => {
  const body = req.body || {};
  const provider = resolveProvider(req, res, body.provider);
  if (!provider) return;
  if (!body.project) return fail(res, 400, 'Paramètre « project » requis.');

  const notified = realtime.notifySchemaReload({
    providerId: provider.id,
    projectId: String(body.project),
    workBranch: body.workBranch || provider.workBranch,
    user: req.gitSession.user,
    exceptClientId: body.clientId ? String(body.clientId) : null
  });

  // Le clone du dépôt de schémas est commun : le rafraîchir change la structure
  // du formulaire pour tout le monde, et jette le brouillon partagé du salon.
  audit.record({
    action: 'project.schema.reload',
    user: req.gitSession.user,
    providerId: provider.id,
    project: { id: String(body.project) },
    detail: { notified }
  });

  res.json({ success: true, notified });
});

module.exports = router;
