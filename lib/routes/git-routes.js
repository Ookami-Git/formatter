const express = require('express');
const yaml = require('js-yaml');

const session = require('../session');
const providersConfig = require('../providers-config');
const { getImplementation } = require('../git-providers');
const manifestLib = require('../manifest');
const workspace = require('../workspace');
const realtime = require('../realtime');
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

router.use(session.attachSession);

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

router.post('/auth/logout', (req, res) => {
  session.clearSession(req, res);
  res.json({ success: true, authenticated: false });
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
    defaultWorkBranch
  });
  return { exists: true, manifest, errors };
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

async function openWorkspaceForRequest(provider, gitSession, projectId, sourceBranch) {
  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider, gitSession);
  const project = await impl.getProject(ctx, projectId);

  const branch = sourceBranch || project.defaultBranch;
  if (!branch) {
    throw new Error("Impossible de déterminer la branche source : le dépôt semble vide.");
  }

  const ws = await workspace.open({
    providerId: provider.id,
    projectId: project.id,
    repoUrl: project.repoUrl,
    sourceBranch: branch,
    workBranch: provider.workBranch,
    credentials: gitSession.git
  });

  return { impl, ctx, project, ws, sourceBranch: branch };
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

    const manifest = manifestState.manifest;
    const { values, from } = readSavedValues(ws, manifest);
    const outputContent = manifest.output.path ? workspace.readFile(ws, manifest.output.path) : null;

    res.json({
      success: true,
      needsSetup: false,
      project,
      sourceBranch: branch,
      workBranch: manifest.git.workBranch || provider.workBranch,
      workBranchExisted: ws.workBranchExisted,
      manifest,
      manifestErrors: manifestState.errors,
      values,
      valuesFrom: from,
      outputContent,
      outputExists: outputContent !== null,
      availableConfigs: availableConfigs()
    });
  } catch (error) {
    handleProviderError(req, res, error, "Ouverture du projet impossible");
  }
});

/**
 * First-time setup: commit a `.formatter.yml` on the work branch.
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

    const result = await workspace.commitAndPush(ws, {
      files: [{ path: providersConfig.MANIFEST_PATH, content: manifestLib.dump(normalized) }],
      message: `chore(formatter): initialisation de ${providersConfig.MANIFEST_PATH}`,
      author: { name: req.gitSession.user.name, email: req.gitSession.user.email || `${req.gitSession.user.username}@users.noreply` },
      credentials: req.gitSession.git
    });

    res.json({
      success: true,
      project,
      sourceBranch: branch,
      workBranch: ws.workBranch,
      manifest: normalized,
      committed: result.pushed,
      commit: result.commit || null
    });
  } catch (error) {
    handleProviderError(req, res, error, "Initialisation du projet impossible");
  }
});

// Build the file set a push will write, from the manifest and the client payload.
function buildFiles(manifest, content, values) {
  const files = [];
  if (manifest.output.path && content !== undefined && content !== null) {
    files.push({ path: manifest.output.path, content: String(content) });
  }
  if (manifest.state.path && values && typeof values === 'object') {
    files.push({
      path: manifest.state.path,
      content: [
        '# Valeurs saisies dans Dynamic Form Formatter.',
        '# Rechargées automatiquement à la réouverture du projet.',
        '',
        yaml.dump(values, { indent: 2, noRefs: true, lineWidth: -1 })
      ].join('\n')
    });
  }
  return files;
}

/**
 * Diff preview: what the push would change, without committing anything.
 */
router.post('/git/diff', async (req, res) => {
  const { project: projectId, sourceBranch, content, values } = req.body || {};
  const provider = resolveProvider(req, res, (req.body || {}).provider);
  if (!provider) return;
  if (!projectId) return fail(res, 400, 'Paramètre « project » requis.');

  try {
    const { ws } = await openWorkspaceForRequest(provider, req.gitSession, projectId, sourceBranch);

    const manifestState = readManifestFromWorkspace(ws, provider.workBranch);
    if (!manifestState.exists) {
      return fail(res, 409, `Projet non initialisé : ${providersConfig.MANIFEST_PATH} est absent.`);
    }

    const preview = await workspace.previewChanges(ws, buildFiles(manifestState.manifest, content, values));
    res.json({ success: true, ...preview });
  } catch (error) {
    handleProviderError(req, res, error, 'Calcul des modifications impossible');
  }
});

/**
 * Publish: commit and push the work branch, then hand back the merge request URL.
 */
router.post('/git/push', async (req, res) => {
  const { project: projectId, sourceBranch, content, values, message } = req.body || {};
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
    const files = buildFiles(manifest, content, values);
    if (files.length === 0) {
      return fail(res, 400, 'Aucun contenu à publier.');
    }

    const user = req.gitSession.user;
    const result = await workspace.commitAndPush(ws, {
      files,
      message: message || manifest.git.commitMessage,
      author: { name: user.name, email: user.email || `${user.username}@users.noreply` },
      credentials: req.gitSession.git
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
    }

    res.json({
      success: true,
      pushed: result.pushed,
      hasChanges: result.hasChanges,
      commit: result.commit || null,
      files: result.files,
      workBranch: ws.workBranch,
      sourceBranch: branch,
      mergeRequestUrl,
      projectUrl: project.webUrl
    });
  } catch (error) {
    handleProviderError(req, res, error, 'Publication impossible');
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
    hasValue: Object.prototype.hasOwnProperty.call(body, 'value')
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

module.exports = router;
