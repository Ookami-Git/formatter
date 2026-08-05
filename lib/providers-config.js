const fs = require('fs');
const yaml = require('js-yaml');
const { supportedTypes } = require('./git-providers');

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

  return {
    id,
    name: provider.name || id,
    type,
    baseUrl,
    ignoreSsl: provider.ignoreSsl === true,
    // Optional hint shown in the login dialog (e.g. where to create a PAT).
    helpUrl: provider.helpUrl || `${baseUrl}/-/user_settings/personal_access_tokens`,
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
function getPublicProviders() {
  return getProviders().map(provider => ({
    id: provider.id,
    name: provider.name,
    type: provider.type,
    baseUrl: provider.baseUrl,
    helpUrl: provider.helpUrl,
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
