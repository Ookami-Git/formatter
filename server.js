// Must run before any module reading process.env at load time (lib/configs.js,
// lib/providers-config.js, lib/session.js...). No-op when no .env file exists,
// and a real environment variable always wins over the file.
require('./lib/env-file').load();

const express = require('express');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const yaml = require('js-yaml');
const crypto = require('crypto');
const parser = require('./lib/parser');
const schemaValidator = require('./lib/schema_validator');
const outputResolver = require('./public/lib/output-resolver');
const httpClient = require('./lib/http-client');
const gitRoutes = require('./lib/routes/git-routes');
const providersConfig = require('./lib/providers-config');
const sessionLib = require('./lib/session');
const {
  CONFIG_SOURCE,
  CONFIG_PATH,
  GIT_REPO_URL_RAW,
  GIT_TOKEN,
  GIT_BRANCH,
  GIT_CONFIG_PATH,
  URL_ADDRESS,
  URL_IGNORE_SSL,
  getConfigsList
} = require('./lib/configs');

const app = express();
const PORT = process.env.PORT || 3000;
// In an image, this is injected from the Docker tag at build time. The package
// version remains the useful fallback for local execution outside Docker.
const APP_VERSION = process.env.APP_VERSION || require('./package.json').version;


// In-memory locks to serialize concurrent git syncs for the same repo+branch
const { acquire: acquireLock } = require('./lib/locks');

const { maskGitUrl, redactSecrets, redactGitError } = require('./lib/git-secrets');

/**
 * Run a git command so a failure can never carry a credential.
 * Node echoes the full command line in the `message` of a failed `execSync`, so
 * an authenticated URL (`https://oauth2:<token>@host`) would otherwise end up in
 * the server logs and in the API response rendered by the UI.
 */
function gitExec(command, options = {}, secrets = []) {
  try {
    return execSync(command, options);
  } catch (error) {
    throw redactGitError(error, secrets);
  }
}

// Concurrency-safe, parameterized Git sync function
async function syncGitRepoDynamic(repoUrl, branch, token, forceRefresh) {
  // Build authenticated repo URL
  let authRepoUrl = repoUrl;
  if (token) {
    const urlMatch = repoUrl.match(/^https?:\/\/([^@]+@)?(.+)$/);
    if (!urlMatch || !urlMatch[1]) {
      const isGitlab = repoUrl.includes('gitlab');
      const protocol = repoUrl.startsWith('https') ? 'https' : 'http';
      const hostAndPath = repoUrl.replace(/^https?:\/\//, '');
      if (isGitlab) {
        authRepoUrl = `${protocol}://oauth2:${token}@${hostAndPath}`;
      } else {
        authRepoUrl = `${protocol}://${token}@${hostAndPath}`;
      }
    }
  }

  // Create unique directory name from URL + Branch hash
  const dirHash = crypto.createHash('md5').update(`${repoUrl}#${branch}`).digest('hex');
  const targetDir = path.join(__dirname, 'git-repos', dirHash);
  
  // Acquire execution lock for this specific repository and branch
  const releaseLock = await acquireLock(dirHash);
  
  try {
    const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
    const gitProxyOpt = proxy ? `-c http.proxy="${proxy}"` : '';

    if (!fs.existsSync(path.join(targetDir, '.git'))) {
      fs.mkdirSync(targetDir, { recursive: true });
      console.log(`[Git] Cloning repository ${maskGitUrl(repoUrl)} (branch: ${branch}) into ${targetDir}...`);
      gitExec(`git ${gitProxyOpt} clone --single-branch --branch "${branch}" --depth 1 "${authRepoUrl}" "${targetDir}"`, { stdio: 'ignore' }, [token]);
    } else if (forceRefresh) {
      console.log(`[Git] Pulling latest changes from branch ${branch} in ${targetDir}...`);
      gitExec(`git ${gitProxyOpt} fetch origin "${branch}" && git ${gitProxyOpt} reset --hard FETCH_HEAD`, { cwd: targetDir, stdio: 'ignore' }, [token]);
    }
    console.log(`[Git] Synchronization successful for directory: ${dirHash}`);
    return targetDir;
  } catch (error) {
    console.error(`[Git] Synchronization failed for ${maskGitUrl(repoUrl)}:`, error.message);
    throw error;
  } finally {
    releaseLock();
  }
}

// Fetch content from an HTTP/HTTPS URL with SSL bypass and proxy support
async function fetchUrlContent(urlStr, ignoreSsl = false, customHeaders = {}) {
  const res = await httpClient.request(urlStr, {
    headers: { 'Accept': 'text/plain, application/json, text/yaml, */*', ...customHeaders },
    ignoreSsl
  });

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Failed to load URL: HTTP status ${res.status}`);
  }
  return res.body;
}

/**
 * Pose la liste canonique des sorties sur un schéma qui les déclare.
 *
 * Le client reçoit des entrées complètes — identifiant attribué, format déduit
 * de l'extension — et n'a plus à refaire ce travail. L'ancien contrat
 * (`outputTemplate` / `outputFormat` à la racine) n'est pas transmis : il n'est
 * plus lu, et le validateur a déjà dit quoi migrer.
 */
function applyOutputs(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;

  if (outputResolver.declaresOutputs(schema)) {
    schema.outputs = outputResolver.normalizeOutputs(schema);
  } else {
    delete schema.outputs;
  }

  delete schema.outputTemplate;
  delete schema.outputFormat;
  return schema;
}

function parseYamlDocs(fileContent) {
  const docsText = fileContent.split(/^---$/m);
  const parsedDocs = [];
  const warnings = [];

  docsText.forEach((docText, index) => {
    const trimmed = docText.trim();
    if (!trimmed) return;

    try {
      const docData = yaml.load(trimmed);
      if (docData && typeof docData === 'object' && Object.keys(docData).length > 0) {
        // Extract tab name from first comment containing formatter_name:
        let tabName = `Configuration ${parsedDocs.length + 1}`;
        const lines = trimmed.split('\n');
        let firstNonEmptyLine = null;
        for (let line of lines) {
          const tLine = line.trim();
          if (tLine !== '') {
            firstNonEmptyLine = tLine;
            break;
          }
        }
        if (firstNonEmptyLine && firstNonEmptyLine.startsWith('#')) {
          const match = firstNonEmptyLine.match(/#\s*formatter_name:\s*(.+)/);
          if (match) {
            tabName = match[1].trim();
          }
        }
        parsedDocs.push({ tabName, schema: docData });
      }
    } catch (e) {
      console.warn(`[YAML] Failed to parse document index ${index}:`, e.message);
      warnings.push(`[Document index ${index}] ${e.message}`);
    }
  });

  const hasDocs = parsedDocs.length > 1;
  parsedDocs.forEach(doc => {
    const docPrefix = hasDocs ? `[${doc.tabName}]` : '';
    const schemaWarnings = schemaValidator.validateYamlSchema(doc.schema, docPrefix);
    warnings.push(...schemaWarnings);
    // Après validation : elle doit voir le schéma tel qu'il est écrit, y compris
    // les clés obsolètes qu'elle signale et que la normalisation retire.
    applyOutputs(doc.schema);
  });

  return {
    data: hasDocs ? parsedDocs : (parsedDocs.length === 1 ? parsedDocs[0].schema : {}),
    isMultiDoc: hasDocs,
    format: 'yaml',
    warnings: warnings
  };
}

// Un schéma JSON déclare ses sorties comme un schéma YAML : il passe par le même
// validateur et la même normalisation.
function parseJsonSchema(fileContent) {
  try {
    const parsed = JSON.parse(fileContent);
    const warnings = schemaValidator.validateYamlSchema(parsed);
    applyOutputs(parsed);
    return { data: parsed, format: 'json', isMultiDoc: false, warnings };
  } catch (e) {
    return { data: {}, format: 'json', isMultiDoc: false, warnings: [`Erreur de syntaxe JSON : ${e.message}`] };
  }
}

function parseConfigContent(fileContent, filePathOrUrl) {
  const ext = path.extname(filePathOrUrl || '').toLowerCase().split('?')[0];

  if (ext === '.tf') {
    const parsed = parser.parseTerraformVariables(fileContent);
    return { data: parsed, format: 'hcl', isMultiDoc: false, warnings: parsed.warnings || [] };
  } else if (ext === '.yaml' || ext === '.yml') {
    return parseYamlDocs(fileContent);
  } else if (ext === '.json') {
    return parseJsonSchema(fileContent);
  }

  // Fallback detection by content
  if (fileContent.includes('variable')) {
    const parsed = parser.parseTerraformVariables(fileContent);
    return { data: parsed, format: 'hcl', isMultiDoc: false, warnings: parsed.warnings || [] };
  }

  try {
    JSON.parse(fileContent);
  } catch {
    return parseYamlDocs(fileContent);
  }
  return parseJsonSchema(fileContent);
}

async function loadSchemaData({ sourceType, localPath, gitRepoUrl, gitBranch, gitToken, gitConfigPath, url, urlIgnoreSsl, refresh }) {
  let resolvedPath = '';
  let fileContent = '';
  let sourceLabel = '';
  let loadedGitBranch = undefined;
  let actualSourceType = sourceType;
  if (!actualSourceType || actualSourceType === 'default') {
    actualSourceType = CONFIG_SOURCE;
  }

  if (actualSourceType === 'git') {
    const repoUrl = (sourceType === 'default' && !gitRepoUrl) ? GIT_REPO_URL_RAW : gitRepoUrl;
    const branch = (sourceType === 'default' && !gitBranch) ? GIT_BRANCH : gitBranch;
    let token = (sourceType === 'default' && gitToken === undefined) ? GIT_TOKEN : gitToken;
    if (token && token.startsWith('$')) {
      token = process.env[token.substring(1)] || '';
    }
    const configPath = (sourceType === 'default' && !gitConfigPath) ? GIT_CONFIG_PATH : gitConfigPath;

    if (!repoUrl) {
      throw new Error('URL du dépôt Git non spécifiée');
    }

    const targetDir = await syncGitRepoDynamic(repoUrl, branch, token, refresh);
    resolvedPath = path.join(targetDir, configPath);
    
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Fichier de configuration non trouvé dans le dépôt Git : ${configPath}`);
    }

    fileContent = fs.readFileSync(resolvedPath, 'utf8');
    // The label is displayed in the UI: never expose credentials pasted in the URL.
    sourceLabel = `${maskGitUrl(repoUrl)} (${branch}) - ${configPath}`;
    loadedGitBranch = branch;
  } else if (actualSourceType === 'url') {
    const urlAddress = (sourceType === 'default' && !url) ? URL_ADDRESS : url;
    const ignoreSsl = (sourceType === 'default' && urlIgnoreSsl === undefined) ? URL_IGNORE_SSL : !!urlIgnoreSsl;

    if (!urlAddress) {
      throw new Error('URL du schéma non spécifiée');
    }

    fileContent = await fetchUrlContent(urlAddress, ignoreSsl);
    resolvedPath = urlAddress;
    sourceLabel = urlAddress;
  } else {
    // Local source
    const pathVal = (sourceType === 'default' && !localPath) ? CONFIG_PATH : localPath;
    resolvedPath = pathVal;
    if (!path.isAbsolute(resolvedPath)) {
      resolvedPath = path.resolve(__dirname, resolvedPath);
    }

    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Fichier de configuration local non trouvé : ${resolvedPath}`);
    }

    fileContent = fs.readFileSync(resolvedPath, 'utf8');
    sourceLabel = resolvedPath;
  }

  let resolvedConfigPath = '';
  if (actualSourceType === 'git') {
    resolvedConfigPath = (sourceType === 'default' && !gitConfigPath) ? GIT_CONFIG_PATH : gitConfigPath;
  } else if (actualSourceType === 'local') {
    const pathVal = (sourceType === 'default' && !localPath) ? CONFIG_PATH : localPath;
    resolvedConfigPath = path.basename(pathVal);
  } else {
    resolvedConfigPath = 'values.yaml';
  }

  const { data, format, isMultiDoc, warnings } = parseConfigContent(fileContent, resolvedPath);

  return {
    success: true,
    isMultiDoc: isMultiDoc,
    data: data,
    source: sourceLabel,
    sourceType: actualSourceType,
    gitBranch: loadedGitBranch,
    format: format,
    configPath: resolvedConfigPath,
    warnings: warnings || [],
    loadedAt: new Date().toISOString()
  };
}

// Add JSON body parser middleware. The limit accommodates generated
// configuration files pushed back to a project repository.
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '5mb' }));

// Serve static assets from public folder
app.use(express.static(path.join(__dirname, 'public')));
app.use('/lib/fontawesome', express.static(path.join(__dirname, 'node_modules', '@fortawesome', 'fontawesome-free')));

// Git project layer: authentication, project browsing, workspaces, real-time
app.use('/api', gitRoutes);

// Initial Sync at startup for all Git configurations
try {
  const configs = getConfigsList();
  configs.forEach(config => {
    if (config.sourceType === 'git' && config.gitRepoUrl) {
      const branch = config.gitBranch || 'main';
      let token = config.gitToken || '';
      if (token && token.startsWith('$')) {
        token = process.env[token.substring(1)] || '';
      }
      syncGitRepoDynamic(config.gitRepoUrl, branch, token, true)
        .then(() => console.log(`[Startup] Initial Git sync successful for config: ${config.id}`))
        .catch(err => console.warn(`[Startup Warning] Initial Git sync failed for config ${config.id}: ${err.message}`));
    }
  });
} catch (e) {
  console.warn('[Startup Warning] Failed to run initial Git sync:', e.message);
}

// Liveness/Readiness Probe for Kubernetes
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Application version, sourced from package.json and kept in sync by semantic-release.
app.get('/api/version', (req, res) => {
  res.json({ version: APP_VERSION });
});

// Endpoint to retrieve list of branches and tags (for Git source only)
app.get('/api/branches', async (req, res) => {
  const configId = req.query.config;
  const configs = getConfigsList();
  let selectedConfig = configs.find(c => c.id === configId);
  if (!selectedConfig) {
    // Une configuration nommée mais inconnue ne doit pas renvoyer les branches
    // d'un autre dépôt : ce sont des versions inexistantes ailleurs.
    if (configId) {
      return res.status(404).json({ success: false, error: `Configuration '${configId}' non trouvée.` });
    }
    selectedConfig = configs[0];
  }

  if (!selectedConfig || selectedConfig.sourceType !== 'git' || !selectedConfig.gitRepoUrl) {
    return res.status(400).json({ success: false, error: "La source de la configuration n'est pas configurée en mode Git." });
  }

  let token = selectedConfig.gitToken || '';
  if (token && token.startsWith('$')) {
    token = process.env[token.substring(1)] || '';
  }

  try {
    const repoUrl = selectedConfig.gitRepoUrl;

    // Build authenticated repo URL
    let authRepoUrl = repoUrl;
    if (token) {
      const urlMatch = repoUrl.match(/^https?:\/\/([^@]+@)?(.+)$/);
      if (!urlMatch || !urlMatch[1]) {
        const isGitlab = repoUrl.includes('gitlab');
        const protocol = repoUrl.startsWith('https') ? 'https' : 'http';
        const hostAndPath = repoUrl.replace(/^https?:\/\//, '');
        if (isGitlab) {
          authRepoUrl = `${protocol}://oauth2:${token}@${hostAndPath}`;
        } else {
          authRepoUrl = `${protocol}://${token}@${hostAndPath}`;
        }
      }
    }

    const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
    const gitProxyOpt = proxy ? `-c http.proxy="${proxy}"` : '';

    console.log(`[Git] Listing remote branches and tags for ${maskGitUrl(repoUrl)}...`);
    const output = gitExec(`git ${gitProxyOpt} ls-remote --heads --tags "${authRepoUrl}"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }, [token]);
    
    const branches = [];
    const tags = [];
    const lines = output.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      
      // Ignore dereferenced annotated tags
      if (trimmed.endsWith('^{}')) continue;

      const headsMatch = trimmed.match(/[a-f0-9]+\s+refs\/heads\/(.+)$/);
      if (headsMatch && headsMatch[1]) {
        branches.push(headsMatch[1]);
        continue;
      }

      const tagsMatch = trimmed.match(/[a-f0-9]+\s+refs\/tags\/(.+)$/);
      if (tagsMatch && tagsMatch[1]) {
        tags.push(tagsMatch[1]);
      }
    }

    // `defaultBranch` : celle que l'administrateur a déclarée pour ce dépôt. Un
    // sélecteur de version peut ainsi la désigner comme telle au lieu de la
    // noyer dans la liste.
    res.json({ success: true, branches: branches, tags: tags, defaultBranch: selectedConfig.gitBranch || '' });
  } catch (error) {
    const safeMessage = redactSecrets(error.message, [token]);
    console.error('[Git] Failed to retrieve branches/tags:', safeMessage);
    res.status(500).json({ success: false, error: 'Impossible de récupérer la liste des branches et tags', details: safeMessage });
  }
});

// Endpoint to load schema (GET)
/**
 * Liste des schémas déclarés, sans en charger aucun.
 *
 * L'écran d'accueil doit proposer les points de départ « hors Git » avant
 * qu'un schéma ne soit chargé : `/api/config` ferait cloner un dépôt ou
 * appeler une URL distante pour rien.
 */
app.get('/api/configs', (req, res) => {
  try {
    const configs = getConfigsList().map(config => ({
      id: config.id,
      name: config.name,
      description: config.description || '',
      sourceType: config.sourceType || 'local'
    }));
    res.json({ success: true, configs });
  } catch (error) {
    const safeMessage = redactSecrets(error.message);
    console.error('Error listing configurations:', safeMessage);
    res.status(500).json({ success: false, error: safeMessage });
  }
});

app.get('/api/config', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const forceRefresh = req.query.refresh === 'true';
  const branchParam = req.query.branch;
  const configId = req.query.config;

  try {
    const configs = getConfigsList();
    let selectedConfig = configs.find(c => c.id === configId);
    if (!selectedConfig) {
      if (configId) {
        return res.status(404).json({ success: false, error: `Configuration '${configId}' non trouvée.` });
      }
      selectedConfig = configs[0];
    }

    if (!selectedConfig) {
      throw new Error("Aucune configuration disponible.");
    }

    const result = await loadSchemaData({
      sourceType: selectedConfig.sourceType,
      localPath: selectedConfig.localPath,
      gitRepoUrl: selectedConfig.gitRepoUrl,
      gitBranch: branchParam || selectedConfig.gitBranch,
      gitToken: selectedConfig.gitToken,
      gitConfigPath: selectedConfig.gitConfigPath,
      url: selectedConfig.url,
      urlIgnoreSsl: selectedConfig.urlIgnoreSsl,
      refresh: forceRefresh
    });

    result.configId = selectedConfig.id;
    result.configsList = configs.map(c => ({ id: c.id, name: c.name, description: c.description }));

    res.json(result);
  } catch (error) {
    const safeMessage = redactSecrets(error.message);
    console.error('Error loading configuration:', safeMessage);
    res.status(500).json({
      success: false,
      error: safeMessage
    });
  }
});

// Endpoint to load form schema only, without template and format definitions (GET)
app.get('/api/form', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const forceRefresh = req.query.refresh === 'true';
  const branchParam = req.query.branch;
  const configId = req.query.config;

  try {
    const configs = getConfigsList();
    let selectedConfig = configs.find(c => c.id === configId);
    if (!selectedConfig) {
      if (configId) {
        return res.status(404).json({ success: false, error: `Configuration '${configId}' non trouvée.` });
      }
      selectedConfig = configs[0];
    }

    if (!selectedConfig) {
      throw new Error("Aucune configuration disponible.");
    }

    const result = await loadSchemaData({
      sourceType: selectedConfig.sourceType,
      localPath: selectedConfig.localPath,
      gitRepoUrl: selectedConfig.gitRepoUrl,
      gitBranch: branchParam || selectedConfig.gitBranch,
      gitToken: selectedConfig.gitToken,
      gitConfigPath: selectedConfig.gitConfigPath,
      url: selectedConfig.url,
      urlIgnoreSsl: selectedConfig.urlIgnoreSsl,
      refresh: forceRefresh
    });

    // Cette route ne décrit que le formulaire : les sorties — fichiers, formats
    // et gabarits de transformation — n'y ont pas leur place.
    const cleanSchema = (schema) => {
      if (!schema || typeof schema !== 'object') return schema;
      const cleaned = { ...schema };
      delete cleaned.outputs;
      return cleaned;
    };

    let formData;
    if (result.isMultiDoc) {
      formData = result.data.map(doc => ({
        tabName: doc.tabName,
        schema: cleanSchema(doc.schema)
      }));
    } else {
      formData = cleanSchema(result.data);
    }

    res.json(formData);
  } catch (error) {
    const safeMessage = redactSecrets(error.message);
    console.error('Error loading form configuration:', safeMessage);
    res.status(500).json({
      success: false,
      error: safeMessage
    });
  }
});


// Helper to pre-populate default schema values recursively
function getDefaultValues(fields) {
  const defaults = {};
  if (!fields || !Array.isArray(fields)) return defaults;

  fields.forEach(field => {
    if (field.type === 'object') {
      if (field.dynamicKeys) {
        defaults[field.name] = field.default !== undefined ? field.default : {};
      } else {
        defaults[field.name] = getDefaultValues(field.fields);
      }
    } else if (field.type === 'array') {
      if (field.default !== undefined) {
        defaults[field.name] = field.default;
      } else {
        defaults[field.name] = [];
      }
    } else {
      if (field.default !== undefined) {
        defaults[field.name] = field.default;
      }
    }
  });
  return defaults;
}

// Helper to deep merge default values with user input
function mergeDeep(target, source) {
  if (typeof target !== 'object' || target === null) return source;
  if (typeof source !== 'object' || source === null) return target;

  const output = { ...target };

  for (const key of Object.keys(source)) {
    if (source[key] !== undefined) {
      if (typeof source[key] === 'object' && source[key] !== null && !Array.isArray(source[key])) {
        if (target[key] !== undefined && typeof target[key] === 'object' && target[key] !== null && !Array.isArray(target[key])) {
          output[key] = mergeDeep(target[key], source[key]);
        } else {
          output[key] = source[key];
        }
      } else {
        output[key] = source[key];
      }
    }
  }
  return output;
}

/**
 * Sortie visée par un appel : identifiant déclaré, ou index à partir de 1.
 * Sans désignation, c'est la première sortie du schéma.
 */
function selectOutput(outputs, requested) {
  if (requested === undefined || requested === null || String(requested).trim() === '') {
    return outputs[0];
  }

  const wanted = String(requested).trim();
  const byId = outputs.find(output => output.id === wanted);
  if (byId) return byId;

  if (/^\d+$/.test(wanted)) {
    const index = Number(wanted) - 1;
    if (index >= 0 && index < outputs.length) return outputs[index];
  }
  return null;
}

// Helper to escape HCL string
function escapeHclString(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

// Convert object data to HCL format
function toHCL(obj, indent = 0) {
  const spaces = '  '.repeat(indent);
  let hcl = '';

  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null) {
      continue;
    }

    const hclKey = key;

    if (typeof value === 'boolean') {
      hcl += `${spaces}${hclKey} = ${value}\n`;
    } else if (typeof value === 'number') {
      hcl += `${spaces}${hclKey} = ${value}\n`;
    } else if (typeof value === 'string') {
      hcl += `${spaces}${hclKey} = "${escapeHclString(value)}"\n`;
    } else if (Array.isArray(value)) {
      if (value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
        hcl += `${spaces}${hclKey} = [\n`;
        value.forEach((item, index) => {
          hcl += `${spaces}  {\n`;
          hcl += toHCL(item, indent + 2);
          hcl += `${spaces}  }${index < value.length - 1 ? ',' : ''}\n`;
        });
        hcl += `${spaces}]\n`;
      } else {
        const itemsStr = value.map(val => {
          if (typeof val === 'string') return `"${escapeHclString(val)}"`;
          return val;
        }).join(', ');
        hcl += `${spaces}${hclKey} = [${itemsStr}]\n`;
      }
    } else if (typeof value === 'object') {
      hcl += `${spaces}${hclKey} = {\n`;
      hcl += toHCL(value, indent + 1);
      hcl += `${spaces}}\n`;
    }
  }
  return hcl;
}

/**
 * Formate des valeurs sans passer par l'interface (POST).
 *
 * Un schéma pouvant produire plusieurs fichiers, `output` désigne la sortie
 * voulue (identifiant ou index) ; sans lui, c'est la première qui répond.
 * `format` et `keepEmpty` restent des surcharges d'appel : ce que la sortie
 * déclare fait foi par défaut.
 */
app.post('/api/format', async (req, res) => {
  // Récupérer les paramètres depuis le query string ou le body
  const configId = req.query.config || req.query.configId || req.body.configId || req.body.config;
  const formatParam = req.query.format || req.body.format;
  const outputParam = req.query.output !== undefined ? req.query.output : req.body.output;
  const keepEmptyParam = req.query.keepEmpty !== undefined
    ? (req.query.keepEmpty === 'true')
    : (req.body.keepEmpty === undefined ? undefined : req.body.keepEmpty === true);
  const schemaInput = req.body.schema;

  // Déterminer les données d'entrée
  let rawInput = null;
  if (req.body.input !== undefined) {
    rawInput = req.body.input;
  } else if (req.body.data !== undefined) {
    rawInput = req.body.data;
  } else if (req.body.formData !== undefined) {
    rawInput = req.body.formData;
  } else {
    // Si aucun wrapper n'est utilisé, tout le body correspond aux valeurs brutes.
    // On clone l'objet pour pouvoir retirer config/schema/format si présents
    rawInput = { ...req.body };
    delete rawInput.config;
    delete rawInput.configId;
    delete rawInput.schema;
    delete rawInput.format;
    delete rawInput.output;
    delete rawInput.keepEmpty;
  }

  if (!rawInput || typeof rawInput !== 'object') {
    return res.status(400).json({
      error: "Les données d'entrée sont requises et doivent être un objet JSON à la racine ou enveloppé dans 'input'."
    });
  }

  try {
    let schemaObj = null;
    let detectedFormat = null;
    const activeConfigId = configId;

    if (activeConfigId) {
      const configs = getConfigsList();
      const selectedConfig = configs.find(c => c.id === activeConfigId);
      if (!selectedConfig) {
        return res.status(404).json({ error: `Configuration '${activeConfigId}' non trouvée.` });
      }

      const schemaResult = await loadSchemaData({
        sourceType: selectedConfig.sourceType,
        localPath: selectedConfig.localPath,
        gitRepoUrl: selectedConfig.gitRepoUrl,
        gitBranch: selectedConfig.gitBranch,
        gitToken: selectedConfig.gitToken,
        gitConfigPath: selectedConfig.gitConfigPath,
        url: selectedConfig.url,
        urlIgnoreSsl: selectedConfig.urlIgnoreSsl,
        refresh: false
      });

      if (!schemaResult.success) {
        throw new Error(`Impossible de charger la configuration '${activeConfigId}': ${schemaResult.error || 'Erreur inconnue'}`);
      }

      schemaObj = schemaResult.data;
      detectedFormat = schemaResult.format;
    } else if (schemaInput) {
      if (typeof schemaInput === 'string') {
        try {
          schemaObj = JSON.parse(schemaInput);
        } catch {
          try {
            schemaObj = yaml.load(schemaInput);
          } catch (yamlErr) {
            throw new Error(`Impossible de parser le schéma fourni directement (JSON ou YAML attendu): ${yamlErr.message}`);
          }
        }
      } else if (typeof schemaInput === 'object') {
        schemaObj = schemaInput;
      } else {
        return res.status(400).json({
          success: false,
          error: "Le schéma doit être un objet ou une chaîne de caractères contenant du JSON ou du YAML."
        });
      }
    } else {
      const configs = getConfigsList();
      if (configs.length > 0) {
        const selectedConfig = configs[0];
        const schemaResult = await loadSchemaData({
          sourceType: selectedConfig.sourceType,
          localPath: selectedConfig.localPath,
          gitRepoUrl: selectedConfig.gitRepoUrl,
          gitBranch: selectedConfig.gitBranch,
          gitToken: selectedConfig.gitToken,
          gitConfigPath: selectedConfig.gitConfigPath,
          url: selectedConfig.url,
          urlIgnoreSsl: selectedConfig.urlIgnoreSsl,
          refresh: false
        });
        schemaObj = schemaResult.data;
        detectedFormat = schemaResult.format;
      } else {
        return res.status(400).json({
          error: "Aucune configuration par défaut disponible sur le serveur, et aucun schéma n'a été fourni dans la requête."
        });
      }
    }

    // Un schéma multi-documents décrit plusieurs formulaires : la sortie demandée
    // désigne du même coup celui auquel les valeurs envoyées appartiennent.
    const documents = Array.isArray(schemaObj)
      ? schemaObj.map(doc => (doc && doc.schema ? doc.schema : doc)).filter(Boolean)
      : [schemaObj];
    if (documents.length === 0) {
      throw new Error("Le schéma résolu ne contient aucun document.");
    }

    const candidates = [];
    documents.forEach(schema => {
      outputResolver.normalizeOutputs(schema).forEach(output => candidates.push({ schema, output }));
    });

    const selected = selectOutput(candidates.map(candidate => candidate.output), outputParam);
    if (!selected) {
      return res.status(404).json({
        error: `Sortie « ${outputParam} » inconnue de ce schéma. `
          + `Sorties déclarées : ${candidates.map(candidate => candidate.output.id).join(', ')}.`
      });
    }

    const targetSchema = candidates.find(candidate => candidate.output === selected).schema;
    const defaults = targetSchema && targetSchema.fields ? getDefaultValues(targetSchema.fields) : {};
    const mergedInput = mergeDeep(defaults, rawInput);

    // La sortie décide du gabarit ; l'appel peut encore imposer le format et le
    // sort des valeurs vides, qui sont des choix de présentation.
    const effective = { ...selected };
    if (keepEmptyParam !== undefined) effective.keepEmpty = keepEmptyParam;

    const resolved = outputResolver.resolveOutput(effective, mergedInput, {
      format: detectedFormat || 'yaml',
      keepEmpty: false
    });

    if (!resolved.included) {
      return res.status(409).json({
        error: `La sortie « ${resolved.id} » n'est pas générée avec ces valeurs : sa condition `
          + `« ${selected.when} » n'est pas remplie.`
      });
    }

    const transformedData = resolved.data;
    const requestedFormat = formatParam ? String(formatParam).toLowerCase() : resolved.format;
    let formattedText = '';

    switch (requestedFormat) {
      case 'json':
        formattedText = JSON.stringify(transformedData, null, 2);
        break;
      case 'hcl':
      case 'tfvars':
        formattedText = toHCL(transformedData).trim();
        if (formattedText === '') {
          formattedText = '# Aucun champ configuré';
        }
        break;
      case 'yaml':
      case 'yml':
      default:
        formattedText = yaml.dump(transformedData, {
          indent: 2,
          noRefs: true,
          lineWidth: -1
        });
        break;
    }

    let contentType = 'text/plain; charset=utf-8';
    if (requestedFormat === 'json') {
      contentType = 'application/json; charset=utf-8';
    } else if (requestedFormat === 'yaml' || requestedFormat === 'yml') {
      contentType = 'text/yaml; charset=utf-8';
    }

    res.setHeader('Content-Type', contentType);
    res.send(formattedText);

  } catch (error) {
    console.error('[API Format] Erreur lors du formatage :', error);
    res.status(500).json({
      error: error.message
    });
  }
});

// Utility helper to navigate objects using dot and bracket notation
function getValueByPath(obj, pathStr) {
  if (!pathStr) return obj;
  // Normalize brackets to dots, e.g., networks[0] -> networks.0
  const normalizedPath = pathStr.replace(/\[['"]?([^\]'"]+)['"]?\]/g, '.$1');
  const segments = normalizedPath.split('.').filter(Boolean);
  let current = obj;
  for (const segment of segments) {
    if (current && typeof current === 'object') {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

// Endpoint to fetch dynamic options from URL (POST)
app.post('/api/options-url', async (req, res) => {
  const { url, ignoreSsl, auth, path: pathStr } = req.body;
  if (!url) {
    return res.status(400).json({ success: false, error: "L'URL est requise." });
  }

  try {
    const customHeaders = {};

    // Handle authentication and secret resolution
    if (auth && typeof auth === 'object') {
      let resolvedToken = '';
      let resolvedUsername = '';
      let resolvedPassword = '';

      if (auth.type === 'bearer') {
        if (auth.tokenEnv && process.env[auth.tokenEnv]) {
          resolvedToken = process.env[auth.tokenEnv];
        } else if (auth.tokenFile && fs.existsSync(auth.tokenFile)) {
          resolvedToken = fs.readFileSync(auth.tokenFile, 'utf8').trim();
        } else {
          resolvedToken = auth.token || '';
        }

        if (resolvedToken) {
          customHeaders['Authorization'] = `Bearer ${resolvedToken}`;
        }
      } else if (auth.type === 'basic') {
        resolvedUsername = auth.username || '';
        if (auth.passwordEnv && process.env[auth.passwordEnv]) {
          resolvedPassword = process.env[auth.passwordEnv];
        } else if (auth.passwordFile && fs.existsSync(auth.passwordFile)) {
          resolvedPassword = fs.readFileSync(auth.passwordFile, 'utf8').trim();
        } else {
          resolvedPassword = auth.password || '';
        }

        const creds = `${resolvedUsername}:${resolvedPassword}`;
        const encoded = Buffer.from(creds).toString('base64');
        customHeaders['Authorization'] = `Basic ${encoded}`;
      }
    }

    // Fetch the URL content with bypass SSL and custom headers
    const rawData = await fetchUrlContent(url, !!ignoreSsl, customHeaders);

    // Try parsing as JSON first, and fallback to YAML
    let parsedData;
    try {
      parsedData = JSON.parse(rawData);
    } catch {
      try {
        parsedData = yaml.load(rawData);
      } catch (err) {
        throw new Error("Impossible de parser le contenu renvoyé par l'URL (JSON ou YAML attendu).");
      }
    }

    // Resolve specific path if defined
    const resolvedVal = getValueByPath(parsedData, pathStr);

    // Format final choices to match optionsForm behavior
    let choices = [];
    if (resolvedVal !== undefined && resolvedVal !== null) {
      if (Array.isArray(resolvedVal)) {
        choices = resolvedVal.map(item => {
          if (item !== null && typeof item === 'object') {
            return {
              value: item.value !== undefined ? item.value : (item.key !== undefined ? item.key : item.name),
              label: item.label !== undefined ? item.label : (item.name !== undefined ? item.name : (item.value !== undefined ? item.value : item.key))
            };
          }
          return item;
        });
      } else if (typeof resolvedVal === 'object') {
        choices = Object.keys(resolvedVal);
      } else {
        choices = [String(resolvedVal)];
      }
    }

    res.json({ success: true, choices });
  } catch (error) {
    console.error(`[optionsUrl] Failed to load options from ${url}:`, error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Mock endpoint for optionsUrl testing
app.get('/api/mock-options', (req, res) => {
  const authHeader = req.headers['authorization'];
  res.json({
    auth_received: authHeader || 'none',
    project: {
      all: {
        networks: [
          "admin-net", "db-net", "web-net", "dmz-net",
          "monitoring-net", "backup-net", "vpn-net", "bi-net",
          "test-net", "staging-net", "prod-net", "security-net",
          "shared-net", "internal-net", "external-net"
        ]
      }
    },
    simple_list: ["dev", "staging", "prod"],
    key_value_object: {
      "zone-1a": "Europe West 1-A",
      "zone-1b": "Europe West 1-B",
      "zone-1c": "Europe West 1-C"
    }
  });
});

// Ephemeral directory cleanup helper
function deleteFolderRecursive(dirPath) {
  if (fs.existsSync(dirPath)) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[Cleanup] Failed to remove directory ${dirPath}:`, err.message);
    }
  }
}

// Endpoint to pull project config (POST)
app.post('/api/sync/pull', async (req, res) => {
  const { repoUrl, token, sourceBranch, targetPath } = req.body;
  if (!repoUrl || !sourceBranch || !targetPath) {
    return res.status(400).json({ success: false, error: 'Paramètres manquants : repoUrl, sourceBranch, et targetPath sont requis.' });
  }

  const pullId = crypto.randomBytes(16).toString('hex');
  const tempDir = path.join(__dirname, 'git-repos', `pull-${pullId}`);

  try {
    let authRepoUrl = repoUrl;
    if (token) {
      const urlMatch = repoUrl.match(/^https?:\/\/([^@]+@)?(.+)$/);
      if (!urlMatch || !urlMatch[1]) {
        const isGitlab = repoUrl.includes('gitlab');
        const protocol = repoUrl.startsWith('https') ? 'https' : 'http';
        const hostAndPath = repoUrl.replace(/^https?:\/\//, '');
        if (isGitlab) {
          authRepoUrl = `${protocol}://oauth2:${token}@${hostAndPath}`;
        } else {
          authRepoUrl = `${protocol}://${token}@${hostAndPath}`;
        }
      }
    }

    const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
    const gitProxyOpt = proxy ? `-c http.proxy="${proxy}"` : '';

    fs.mkdirSync(tempDir, { recursive: true });
    console.log(`[Git Pull] Ephemeral clone of ${maskGitUrl(repoUrl)} on branch ${sourceBranch}...`);

    let cloneSuccess = false;
    try {
      gitExec(`git ${gitProxyOpt} clone --single-branch --branch "${sourceBranch}" --depth 1 "${authRepoUrl}" "${tempDir}"`, { stdio: 'ignore' }, [token]);
      cloneSuccess = true;
    } catch (cloneErr) {
      console.warn(`[Git Pull] Shallow clone failed, trying full clone: ${cloneErr.message}`);
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
        fs.mkdirSync(tempDir, { recursive: true });
        gitExec(`git ${gitProxyOpt} clone "${authRepoUrl}" "${tempDir}"`, { stdio: 'ignore' }, [token]);
        cloneSuccess = true;

        if (fs.existsSync(path.join(tempDir, '.git'))) {
          try {
            gitExec(`git checkout "${sourceBranch}"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
          } catch (checkoutErr) {
            console.warn(`[Git Pull] Checkout of ${sourceBranch} failed: ${checkoutErr.message}`);
          }
        }
      } catch (fallbackErr) {
        throw new Error(`Échec du clonage du dépôt Git : ${fallbackErr.message}`);
      }
    }

    const cleanTargetPath = targetPath.replace(/^[\\/.]+/, '').replace(/\\/g, '/');
    const targetFullPath = path.join(tempDir, cleanTargetPath);
    const targetDirname = path.dirname(targetFullPath);
    const abstractFullPath = path.join(targetDirname, '.formatter-abstract-values.yml');

    let parsedData = null;
    let mode = 'classic';
    let warnings = [];

    if (fs.existsSync(abstractFullPath)) {
      console.log(`[Git Pull] Abstract values file found at ${abstractFullPath}`);
      const fileContent = fs.readFileSync(abstractFullPath, 'utf8');
      try {
        parsedData = yaml.load(fileContent);
        mode = 'abstract';
      } catch (yamlErr) {
        throw new Error(`Erreur de parsing de .formatter-abstract-values.yml : ${yamlErr.message}`);
      }
    } else if (fs.existsSync(targetFullPath)) {
      console.log(`[Git Pull] Classic configuration file found at ${targetFullPath}`);
      const fileContent = fs.readFileSync(targetFullPath, 'utf8');
      try {
        const parsed = parseConfigContent(fileContent, targetFullPath);
        parsedData = parsed.data;
        mode = 'classic';
        warnings = parsed.warnings || [];
      } catch (parseErr) {
        throw new Error(`Erreur de parsing du fichier cible ${targetPath} : ${parseErr.message}`);
      }
    } else {
      console.log(`[Git Pull] Target path ${targetPath} does not exist in branch ${sourceBranch}`);
      return res.json({
        success: true,
        data: {},
        mode: 'none',
        message: `Le fichier cible n'existe pas encore dans la branche ${sourceBranch}. Le formulaire reste vide.`
      });
    }

    res.json({
      success: true,
      data: parsedData,
      mode: mode,
      warnings: warnings
    });

  } catch (error) {
    const safeMessage = redactSecrets(error.message, [token]);
    console.error(`[Git Pull] Error: ${safeMessage}`);
    res.status(500).json({ success: false, error: safeMessage });
  } finally {
    deleteFolderRecursive(tempDir);
  }
});

// Endpoint to commit project config (POST)
app.post('/api/sync/commit', async (req, res) => {
  const { repoUrl, token, sourceBranch, destBranch, targetPath, content, abstractValues } = req.body;
  if (!repoUrl || !sourceBranch || !destBranch || !targetPath || content === undefined) {
    return res.status(400).json({ success: false, error: 'Paramètres manquants : repoUrl, sourceBranch, destBranch, targetPath, et content sont requis.' });
  }

  const commitId = crypto.randomBytes(16).toString('hex');
  const tempDir = path.join(__dirname, 'git-repos', `commit-${commitId}`);

  try {
    let authRepoUrl = repoUrl;
    if (token) {
      const urlMatch = repoUrl.match(/^https?:\/\/([^@]+@)?(.+)$/);
      if (!urlMatch || !urlMatch[1]) {
        const isGitlab = repoUrl.includes('gitlab');
        const protocol = repoUrl.startsWith('https') ? 'https' : 'http';
        const hostAndPath = repoUrl.replace(/^https?:\/\//, '');
        if (isGitlab) {
          authRepoUrl = `${protocol}://oauth2:${token}@${hostAndPath}`;
        } else {
          authRepoUrl = `${protocol}://${token}@${hostAndPath}`;
        }
      }
    }

    const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
    const gitProxyOpt = proxy ? `-c http.proxy="${proxy}"` : '';

    fs.mkdirSync(tempDir, { recursive: true });
    console.log(`[Git Commit] Ephemeral clone of ${maskGitUrl(repoUrl)} on branch ${sourceBranch}...`);

    let clonedSuccessfully = false;
    let isRepoEmpty = false;
    try {
      gitExec(`git ${gitProxyOpt} clone --single-branch --branch "${sourceBranch}" --depth 1 "${authRepoUrl}" "${tempDir}"`, { stdio: 'ignore' }, [token]);
      clonedSuccessfully = true;
    } catch (cloneErr) {
      console.warn(`[Git Commit] Shallow clone of branch ${sourceBranch} failed, trying full clone: ${cloneErr.message}`);
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
        fs.mkdirSync(tempDir, { recursive: true });
        gitExec(`git ${gitProxyOpt} clone "${authRepoUrl}" "${tempDir}"`, { stdio: 'ignore' }, [token]);
        clonedSuccessfully = true;

        try {
          gitExec(`git log -1`, { cwd: tempDir, stdio: 'ignore' }, [token]);
        } catch (e) {
          isRepoEmpty = true;
        }
      } catch (fallbackErr) {
        throw new Error(`Échec du clonage du dépôt Git : ${fallbackErr.message}`);
      }
    }

    if (isRepoEmpty) {
      console.log(`[Git Commit] Repository is empty. Creating branch ${destBranch}...`);
      gitExec(`git checkout -b "${destBranch}"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
    } else {
      if (destBranch !== sourceBranch) {
        console.log(`[Git Commit] Branching from ${sourceBranch} to ${destBranch}...`);
        try {
          gitExec(`git checkout -b "${destBranch}"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
        } catch (branchErr) {
          console.warn(`[Git Commit] Branch ${destBranch} already exists locally, checking out and resetting: ${branchErr.message}`);
          gitExec(`git checkout "${destBranch}"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
          gitExec(`git reset --hard origin/${sourceBranch}`, { cwd: tempDir, stdio: 'ignore' }, [token]);
        }
      } else {
        console.log(`[Git Commit] Staying on branch ${sourceBranch}...`);
      }
    }

    const cleanTargetPath = targetPath.replace(/^[\\/.]+/, '').replace(/\\/g, '/');
    const targetFullPath = path.join(tempDir, cleanTargetPath);
    const targetDirname = path.dirname(targetFullPath);
    fs.mkdirSync(targetDirname, { recursive: true });

    fs.writeFileSync(targetFullPath, content, 'utf8');
    console.log(`[Git Commit] Wrote target configuration file to ${targetFullPath}`);

    let filesToCommit = [cleanTargetPath];

    if (abstractValues && typeof abstractValues === 'object' && Object.keys(abstractValues).length > 0) {
      const abstractFullPath = path.join(targetDirname, '.formatter-abstract-values.yml');
      const abstractYaml = yaml.dump(abstractValues, { indent: 2 });
      fs.writeFileSync(abstractFullPath, abstractYaml, 'utf8');
      console.log(`[Git Commit] Wrote abstract values file to ${abstractFullPath}`);

      const relativeAbstractPath = path.relative(tempDir, abstractFullPath).replace(/\\/g, '/');
      filesToCommit.push(relativeAbstractPath);
    }

    gitExec(`git config user.name "Form Generator"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
    gitExec(`git config user.email "form-generator@local"`, { cwd: tempDir, stdio: 'ignore' }, [token]);

    for (const file of filesToCommit) {
      gitExec(`git add "${file}"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
    }

    let hasChanges = true;
    try {
      execSync(`git diff --cached --exit-code`, { cwd: tempDir, stdio: 'ignore' });
      hasChanges = false;
    } catch (diffErr) {
      hasChanges = true;
    }

    if (hasChanges) {
      gitExec(`git commit -m "update: configuration updated via dynamic form"`, { cwd: tempDir, stdio: 'ignore' }, [token]);
      console.log(`[Git Commit] Committed changes.`);
    } else {
      console.log(`[Git Commit] No changes detected. Pushing HEAD anyway.`);
    }

    let pushCmd = `git ${gitProxyOpt} push`;
    if (destBranch === 'feature/form-update') {
      pushCmd += ` --force origin "${destBranch}"`;
    } else {
      pushCmd += ` origin "${destBranch}"`;
    }

    if (isRepoEmpty) {
      pushCmd = `git ${gitProxyOpt} push -u origin "${destBranch}"`;
    }

    console.log(`[Git Commit] Pushing to branch ${destBranch}...`);
    gitExec(pushCmd, { cwd: tempDir, stdio: 'ignore' }, [token]);
    console.log(`[Git Commit] Push successful!`);

    let webUrl = repoUrl.replace(/(https?:\/\/)([^@]+@)?/, '$1').replace(/\.git$/, '');
    let mergeRequestUrl = '';
    let pushedDirectly = (destBranch === sourceBranch);

    if (!pushedDirectly) {
      if (webUrl.includes('gitlab')) {
        mergeRequestUrl = `${webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(destBranch)}&merge_request[target_branch]=${encodeURIComponent(sourceBranch)}`;
      } else if (webUrl.includes('github')) {
        mergeRequestUrl = `${webUrl}/compare/${encodeURIComponent(sourceBranch)}...${encodeURIComponent(destBranch)}?expand=1`;
      } else {
        mergeRequestUrl = webUrl;
      }
    } else {
      if (webUrl.includes('gitlab')) {
        mergeRequestUrl = `${webUrl}/-/tree/${encodeURIComponent(destBranch)}`;
      } else if (webUrl.includes('github')) {
        mergeRequestUrl = `${webUrl}/tree/${encodeURIComponent(destBranch)}`;
      } else {
        mergeRequestUrl = webUrl;
      }
    }

    res.json({
      success: true,
      pushedDirectly: pushedDirectly,
      destBranch: destBranch,
      mergeRequestUrl: mergeRequestUrl
    });

  } catch (error) {
    const safeMessage = redactSecrets(error.message, [token]);
    console.error(`[Git Commit] Error: ${safeMessage}`);
    res.status(500).json({ success: false, error: safeMessage });
  } finally {
    deleteFolderRecursive(tempDir);
  }
});

// Fallback to index.html for SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start the server
app.listen(PORT, () => {
  console.log(`===================================================`);
  console.log(` Config Form Generator server started!`);
  console.log(` Port: ${PORT}`);
  try {
    const configs = getConfigsList();
    console.log(` Loaded ${configs.length} configuration(s):`);
    configs.forEach(config => {
      console.log(`  - [${config.id}] ${config.name} (${config.sourceType})`);
      if (config.sourceType === 'git') {
        console.log(`    Repo: ${maskGitUrl(config.gitRepoUrl)} (branch: ${config.gitBranch || 'main'})`);
      } else if (config.sourceType === 'url') {
        console.log(`    URL: ${config.url}`);
      } else {
        console.log(`    Path: ${config.localPath}`);
      }
    });
  } catch (e) {
    console.log(` Error listing configurations: ${e.message}`);
  }

  try {
    const providers = providersConfig.getProviders();
    if (providers.length === 0) {
      console.log(` Gestion de projets Git : désactivée (GIT_PROVIDERS_JSON / GIT_PROVIDERS_FILE non défini)`);
    } else {
      console.log(` Gestion de projets Git : ${providers.length} forge(s), branche de travail « ${providersConfig.WORK_BRANCH} »`);
      providers.forEach(provider => {
        const groups = provider.roots.filter(root => root.type === 'group').length;
        const projects = provider.roots.length - groups;
        console.log(`  - [${provider.id}] ${provider.name} (${provider.type}) → ${provider.baseUrl}`);
        console.log(`    Racines : ${groups} groupe(s), ${projects} projet(s)`);
      });
      if (sessionLib.isUsingEphemeralKey()) {
        console.log(`  ⚠ SESSION_SECRET non défini : définissez-le pour conserver les sessions entre redémarrages.`);
      }
    }
  } catch (e) {
    console.log(` Error listing Git providers: ${e.message}`);
  }
  console.log(`===================================================`);
});
