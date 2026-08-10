const fs = require('fs');
const yaml = require('js-yaml');
const { supportedTypes, getImplementation } = require('./git-providers');

/**
 * Administrator-side declaration of the Git forges and of the entry points
 * (groups / projects) users are allowed to browse.
 *
 * Read-only by design: the list comes from GIT_PROVIDERS_JSON or from a file
 * mounted through GIT_PROVIDERS_FILE (typically a Kubernetes ConfigMap), so a
 * deployment stays reproducible and nothing is persisted by the application.
 */

// Branch every user edit lands on, never the source branch.
const WORK_BRANCH = process.env.FORMATTER_WORK_BRANCH || 'formatter';
// Per-project configuration file, committed at the repository root.
const MANIFEST_PATH = process.env.FORMATTER_MANIFEST_PATH || '.formatter.yml';

let cachedProviders = null;

function normalizeRoot(root, index) {
  if (!root) return null;

  // Shorthand: "group:1234" / "project:my-group/my-app"
  if (typeof root === 'string') {
    const match = root.match(/^\s*(group|project)\s*:\s*(.+)\s*$/i);
    if (match) {
      return { type: match[1].toLowerCase(), id: match[2].trim() };
    }
    return { type: 'project', id: root.trim() };
  }

  const type = String(root.type || 'project').toLowerCase();
  const id = root.id !== undefined ? String(root.id).trim() : '';
  if (!id) {
    console.warn(`[Providers] Racine #${index} ignorée : identifiant manquant.`);
    return null;
  }
  if (type !== 'group' && type !== 'project') {
    console.warn(`[Providers] Racine « ${id} » ignorée : type « ${type} » inconnu (attendu : group ou project).`);
    return null;
  }
  return { type, id, name: root.name || undefined };
}

/**
 * OAuth application declared for a forge: what the administrator registers on
 * the forge side, so users only click a button.
 *
 * The secret is expected to come from the environment (`clientSecretEnv`) when
 * the declaration itself is a ConfigMap. Without any secret the flow still
 * works if the application is declared as public on the forge, PKCE being
 * always used.
 */
function normalizeOAuth(raw, providerId, type) {
  if (!raw || typeof raw !== 'object') return null;

  const clientId = String(raw.clientId || raw.client_id || '').trim();
  if (!clientId) {
    console.warn(`[Providers] Forge « ${providerId} » : bloc oauth ignoré, clientId manquant.`);
    return null;
  }

  const impl = getImplementation(type);
  if (!impl.oauth) {
    console.warn(`[Providers] Forge « ${providerId} » : le type « ${type} » ne gère pas OAuth, bloc ignoré.`);
    return null;
  }

  const fromEnv = raw.clientSecretEnv ? process.env[String(raw.clientSecretEnv).trim()] : null;
  const clientSecret = String(fromEnv || raw.clientSecret || raw.client_secret || '').trim();
  if (raw.clientSecretEnv && !fromEnv) {
    console.warn(
      `[Providers] Forge « ${providerId} » : la variable ${raw.clientSecretEnv} est vide,`
      + ' la connexion OAuth se fera sans secret client (application publique attendue).'
    );
  }

  const declaredScopes = raw.scopes || raw.scope;
  const scopes = (Array.isArray(declaredScopes) ? declaredScopes : String(declaredScopes || '').split(/[\s,]+/))
    .map(scope => String(scope).trim())
    .filter(Boolean);

  return {
    clientId,
    clientSecret: clientSecret || null,
    scopes: scopes.length ? scopes : impl.oauth.defaultScopes.slice(),
    // Laissée vide, l'adresse de retour est déduite de la requête.
    redirectUri: String(raw.redirectUri || raw.redirect_uri || '').trim() || null
  };
}

function normalizeProvider(provider, index) {
  if (!provider || typeof provider !== 'object') return null;

  const type = String(provider.type || 'gitlab').toLowerCase();
  if (!supportedTypes().includes(type)) {
    console.warn(`[Providers] Forge #${index} ignorée : type « ${type} » non supporté.`);
    return null;
  }

  const baseUrl = String(provider.baseUrl || provider.url || '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    console.warn(`[Providers] Forge #${index} ignorée : baseUrl manquante.`);
    return null;
  }

  const id = String(provider.id || `provider-${index}`).trim();
  const roots = (Array.isArray(provider.roots) ? provider.roots : [])
    .map(normalizeRoot)
    .filter(Boolean);

  if (roots.length === 0) {
    console.warn(`[Providers] Forge « ${id} » déclarée sans racine : aucun projet ne sera visible.`);
  }

  const oauth = normalizeOAuth(provider.oauth, id, type);

  // Sans OAuth, le jeton personnel est le seul moyen d'entrer : le désactiver
  // fermerait la forge à tout le monde.
  let allowTokenLogin = provider.allowTokenLogin !== false;
  if (!allowTokenLogin && !oauth) {
    console.warn(`[Providers] Forge « ${id} » : allowTokenLogin ignoré, aucune connexion OAuth n'est déclarée.`);
    allowTokenLogin = true;
  }

  return {
    id,
    name: provider.name || id,
    type,
    baseUrl,
    ignoreSsl: provider.ignoreSsl === true,
    // Optional hint shown in the login dialog (e.g. where to create a PAT).
    helpUrl: provider.helpUrl || `${baseUrl}/-/user_settings/personal_access_tokens`,
    oauth,
    allowTokenLogin,
    allowPasswordLogin: provider.allowPasswordLogin !== false,
    workBranch: provider.workBranch || WORK_BRANCH,
    roots
  };
}

function loadRawProviders() {
  const inlineJson = process.env.GIT_PROVIDERS_JSON;
  if (inlineJson) {
    try {
      return JSON.parse(inlineJson);
    } catch (e) {
      console.error('[Providers] GIT_PROVIDERS_JSON illisible :', e.message);
    }
  }

  const filePath = process.env.GIT_PROVIDERS_FILE;
  if (filePath && fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return /\.ya?ml$/i.test(filePath) ? yaml.load(content) : JSON.parse(content);
    } catch (e) {
      console.error(`[Providers] GIT_PROVIDERS_FILE (${filePath}) illisible :`, e.message);
    }
  }

  return [];
}

function getProviders() {
  if (cachedProviders) return cachedProviders;

  let raw = loadRawProviders();
  if (raw && !Array.isArray(raw) && typeof raw === 'object') {
    raw = Array.isArray(raw.providers)
      ? raw.providers
      : Object.entries(raw).map(([id, value]) => ({ id, ...value }));
  }

  cachedProviders = (Array.isArray(raw) ? raw : [])
    .map(normalizeProvider)
    .filter(Boolean);

  return cachedProviders;
}

function getProvider(providerId) {
  return getProviders().find(provider => provider.id === providerId) || null;
}

// Shape handed to the browser: no secret involved, but keep it explicit.
// Of the OAuth application, only its existence is published — it is what makes
// the « se connecter avec la forge » button appear.
function getPublicProviders() {
  return getProviders().map(provider => ({
    id: provider.id,
    name: provider.name,
    type: provider.type,
    baseUrl: provider.baseUrl,
    helpUrl: provider.helpUrl,
    oauth: !!provider.oauth,
    allowTokenLogin: provider.allowTokenLogin,
    allowPasswordLogin: provider.allowPasswordLogin,
    workBranch: provider.workBranch,
    rootCount: provider.roots.length
  }));
}

module.exports = {
  WORK_BRANCH,
  MANIFEST_PATH,
  getProviders,
  getProvider,
  getPublicProviders
};
