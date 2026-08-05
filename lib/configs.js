const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

/**
 * Declaration of the schemas served by this instance.
 *
 * Extracted from server.js so that the Git project layer can validate a
 * project's `.formatter.yml` against the same list the form uses.
 */

const ROOT_DIR = path.join(__dirname, '..');

// Configuration sources (Server Defaults)
const CONFIG_SOURCE = process.env.CONFIG_SOURCE || 'local'; // 'local', 'git', or 'url'
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(ROOT_DIR, 'examples', 'schema.yaml');

// Git settings (Server Defaults)
const GIT_REPO_URL_RAW = process.env.GIT_REPO_URL;
const GIT_TOKEN = process.env.GIT_TOKEN || '';
const GIT_BRANCH = process.env.GIT_BRANCH || 'main';
const GIT_CONFIG_PATH = process.env.GIT_CONFIG_PATH || 'variables.tf';

// URL settings (Server Defaults)
const URL_ADDRESS = process.env.URL_ADDRESS || '';
const URL_IGNORE_SSL = process.env.URL_IGNORE_SSL === 'true';

// Multi-configuration environment variables
const CONFIGS_JSON = process.env.CONFIGS_JSON;
const CONFIGS_FILE = process.env.CONFIGS_FILE;
const CONFIGS_DIR = process.env.CONFIGS_DIR;

function coerceList(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.configs)) return parsed.configs;
    return Object.entries(parsed).map(([id, conf]) => ({ id, ...conf }));
  }
  return [];
}

function getConfigsList() {
  let list = [];

  // 1. Check CONFIGS_JSON
  if (CONFIGS_JSON) {
    try {
      list = coerceList(JSON.parse(CONFIGS_JSON));
    } catch (e) {
      console.error('[MultiConfig] Failed to parse CONFIGS_JSON:', e.message);
    }
  }

  // 2. Check CONFIGS_FILE
  if (list.length === 0 && CONFIGS_FILE && fs.existsSync(CONFIGS_FILE)) {
    try {
      const fileContent = fs.readFileSync(CONFIGS_FILE, 'utf8');
      const parsed = (CONFIGS_FILE.endsWith('.yaml') || CONFIGS_FILE.endsWith('.yml'))
        ? yaml.load(fileContent)
        : JSON.parse(fileContent);
      list = coerceList(parsed);
    } catch (e) {
      console.error('[MultiConfig] Failed to parse CONFIGS_FILE:', e.message);
    }
  }

  // 3. Check CONFIGS_DIR or directory fallback
  let dirToScan = CONFIGS_DIR;
  if (!list.length && !dirToScan && CONFIG_SOURCE === 'local' && CONFIG_PATH) {
    try {
      if (fs.statSync(CONFIG_PATH).isDirectory()) {
        dirToScan = CONFIG_PATH;
      }
    } catch (e) {
      // Ignore
    }
  }

  if (!list.length && dirToScan && fs.existsSync(dirToScan)) {
    try {
      const files = fs.readdirSync(dirToScan);
      const supportedExtensions = ['.yaml', '.yml', '.json', '.tf'];
      for (const file of files) {
        const ext = path.extname(file).toLowerCase();
        if (supportedExtensions.includes(ext)) {
          const id = path.basename(file, ext);
          list.push({
            id: id,
            name: id.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
            sourceType: 'local',
            localPath: path.join(dirToScan, file)
          });
        }
      }
    } catch (e) {
      console.error('[MultiConfig] Failed to scan CONFIGS_DIR:', e.message);
    }
  }

  // 4. Fallback to the single default config
  if (list.length === 0) {
    list.push({
      id: 'default',
      name: 'Configuration principale',
      sourceType: CONFIG_SOURCE,
      localPath: CONFIG_PATH,
      gitRepoUrl: GIT_REPO_URL_RAW,
      gitBranch: GIT_BRANCH,
      gitToken: GIT_TOKEN,
      gitConfigPath: GIT_CONFIG_PATH,
      url: URL_ADDRESS,
      urlIgnoreSsl: URL_IGNORE_SSL
    });
  }

  // Ensure each item has a unique id and name
  return list.map((item, index) => {
    const id = item.id || `config-${index}`;
    return { ...item, id, name: item.name || id };
  });
}

module.exports = {
  ROOT_DIR,
  CONFIG_SOURCE,
  CONFIG_PATH,
  GIT_REPO_URL_RAW,
  GIT_TOKEN,
  GIT_BRANCH,
  GIT_CONFIG_PATH,
  URL_ADDRESS,
  URL_IGNORE_SSL,
  getConfigsList
};
