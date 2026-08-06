const path = require('path');
const yaml = require('js-yaml');

/**
 * `.formatter.yml` — the per-project contract.
 *
 * It tells the application which schema a project is based on, where the
 * generated configuration must be written and which branch the project is based
 * on, so an already-started project opens without asking anything.
 *
 * `git.sourceBranch` is the shared truth for that base: it lives on the work
 * branch, so every user opens the project on the same branch instead of each
 * cloning whatever they happened to pick.
 */

const MANIFEST_VERSION = 1;
const DEFAULT_STATE_FILENAME = '.formatter-values.yml';
// Written by earlier versions next to the target file; still read for compatibility.
const LEGACY_STATE_FILENAME = '.formatter-abstract-values.yml';
const DEFAULT_COMMIT_MESSAGE = 'chore(formatter): mise à jour de la configuration';

const SUPPORTED_FORMATS = ['yaml', 'json', 'hcl'];

function inferFormatFromPath(filePath) {
  const extension = path.extname(String(filePath || '')).toLowerCase();
  if (extension === '.json') return 'json';
  if (extension === '.tf' || extension === '.tfvars' || extension === '.hcl') return 'hcl';
  return 'yaml';
}

// Reject absolute paths and traversal so a manifest can never write outside the repo.
function sanitizeRepoPath(value) {
  const normalized = String(value || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();

  const segments = normalized.split('/').filter(segment => segment && segment !== '.');
  if (segments.some(segment => segment === '..')) {
    throw new Error(`Chemin invalide « ${value} » : la remontée de répertoire (..) est interdite.`);
  }
  return segments.join('/');
}

// Où sont rangées les valeurs du formulaire quand le manifeste ne le dit pas :
// à côté du fichier généré, pour que les deux se déplacent ensemble.
function defaultStatePath(outputPath) {
  const outputDir = outputPath ? path.posix.dirname(outputPath) : '';
  return outputDir && outputDir !== '.' ? `${outputDir}/${DEFAULT_STATE_FILENAME}` : DEFAULT_STATE_FILENAME;
}

function applyDefaults(input, options = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const config = source.config && typeof source.config === 'object' ? source.config : {};
  const output = source.output && typeof source.output === 'object' ? source.output : {};
  const state = source.state && typeof source.state === 'object' ? source.state : {};
  const git = source.git && typeof source.git === 'object' ? source.git : {};

  const outputPath = sanitizeRepoPath(output.path);

  const statePath = state.path
    ? sanitizeRepoPath(state.path)
    : defaultStatePath(outputPath);

  return {
    version: Number(source.version) || MANIFEST_VERSION,
    config: {
      id: config.id ? String(config.id).trim() : '',
      ref: config.ref ? String(config.ref).trim() : ''
    },
    output: {
      path: outputPath,
      format: SUPPORTED_FORMATS.includes(String(output.format || '').toLowerCase())
        ? String(output.format).toLowerCase()
        : inferFormatFromPath(outputPath),
      keepEmpty: output.keepEmpty === true
    },
    state: {
      path: statePath
    },
    git: {
      workBranch: git.workBranch ? String(git.workBranch).trim() : (options.defaultWorkBranch || 'formatter'),
      // Base du projet et cible des merge requests. Vide pour un manifeste
      // écrit par une version antérieure : la branche demandée fait alors foi.
      sourceBranch: git.sourceBranch ? String(git.sourceBranch).trim() : (options.defaultSourceBranch || ''),
      commitMessage: git.commitMessage ? String(git.commitMessage) : DEFAULT_COMMIT_MESSAGE
    }
  };
}

/**
 * Parse a manifest file. Throws on malformed YAML; structural problems are
 * returned as `errors` so the UI can walk the user through fixing them.
 */
function parse(content, options = {}) {
  let raw;
  try {
    raw = yaml.load(content);
  } catch (e) {
    throw new Error(`Fichier .formatter.yml illisible : ${e.message}`);
  }

  if (raw === null || raw === undefined || raw === '') {
    return { manifest: applyDefaults({}, options), errors: ['Le fichier .formatter.yml est vide.'] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Fichier .formatter.yml invalide : un objet YAML est attendu à la racine.');
  }

  const manifest = applyDefaults(raw, options);
  return { manifest, errors: validate(manifest, options) };
}

function validate(manifest, options = {}) {
  const errors = [];

  if (!manifest.config.id) {
    errors.push("config.id est requis : indiquez la configuration de l'application sur laquelle se base ce projet.");
  } else if (Array.isArray(options.availableConfigIds) && options.availableConfigIds.length > 0
    && !options.availableConfigIds.includes(manifest.config.id)) {
    errors.push(`config.id « ${manifest.config.id} » est inconnu de cette instance. Configurations disponibles : ${options.availableConfigIds.join(', ')}.`);
  }

  if (!manifest.output.path) {
    errors.push('output.path est requis : indiquez le chemin du fichier de configuration à générer.');
  }

  if (manifest.version !== MANIFEST_VERSION) {
    errors.push(`Version de manifeste non supportée (${manifest.version}) : version ${MANIFEST_VERSION} attendue.`);
  }

  return errors;
}

// Serialize with a short header so the file stays self-explanatory in the repo.
function dump(manifest) {
  const normalized = applyDefaults(manifest);
  const body = yaml.dump(normalized, { indent: 2, noRefs: true, lineWidth: -1 });

  return [
    '# Configuration Formatter de ce projet.',
    '# Généré par Dynamic Form Formatter — modifiable à la main.',
    '#',
    "# config.id        : identifiant du schéma déclaré dans l'application",
    '# config.ref       : branche ou tag du dépôt de schéma (vide = branche par défaut)',
    '# output.path      : fichier de configuration généré, relatif à la racine du dépôt',
    '# state.path       : valeurs saisies dans le formulaire, rechargées à la réouverture',
    '# git.sourceBranch : branche de base du projet et cible des merge requests',
    '',
    body
  ].join('\n');
}

// Candidate locations for the saved form values, most specific first.
function stateCandidates(manifest) {
  const candidates = [manifest.state.path];
  const outputDir = manifest.output.path ? path.posix.dirname(manifest.output.path) : '';
  if (outputDir && outputDir !== '.') {
    candidates.push(`${outputDir}/${LEGACY_STATE_FILENAME}`);
  }
  candidates.push(LEGACY_STATE_FILENAME);
  return [...new Set(candidates.filter(Boolean))];
}

module.exports = {
  MANIFEST_VERSION,
  DEFAULT_STATE_FILENAME,
  LEGACY_STATE_FILENAME,
  DEFAULT_COMMIT_MESSAGE,
  SUPPORTED_FORMATS,
  inferFormatFromPath,
  sanitizeRepoPath,
  defaultStatePath,
  applyDefaults,
  parse,
  validate,
  dump,
  stateCandidates
};
