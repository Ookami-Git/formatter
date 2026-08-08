const path = require('path');
const yaml = require('js-yaml');

const { OUTPUT_FORMATS, inferFormatFromPath } = require('../public/lib/output-resolver');

/**
 * `.formatter.yml` — the per-project contract.
 *
 * It tells the application which schema a project is based on, where the
 * generated configuration must be written and which branch the project is based
 * on, so an already-started project opens without asking anything.
 *
 * `outputs` est la liste des fichiers du projet. Un schéma qui déclare ses
 * sorties la remplit lui-même — chemins compris, qui peuvent dépendre des
 * valeurs saisies — et cette liste est alors le relevé de ce qui a été écrit au
 * dernier commit : c'est elle qui permet de retirer du dépôt un fichier qu'un
 * changement de valeurs a déplacé. Pour un schéma muet, elle porte l'unique
 * fichier saisi par l'utilisateur à l'initialisation.
 *
 * `git.sourceBranch` is the shared truth for that base: it lives on the work
 * branch, so every user opens the project on the same branch instead of each
 * cloning whatever they happened to pick.
 */

const MANIFEST_VERSION = 2;
const DEFAULT_STATE_FILENAME = '.formatter-values.yml';
// Written by earlier versions next to the target file; still read for compatibility.
const LEGACY_STATE_FILENAME = '.formatter-abstract-values.yml';
const DEFAULT_COMMIT_MESSAGE = 'chore(formatter): mise à jour de la configuration';

const SUPPORTED_FORMATS = OUTPUT_FORMATS;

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

// Les valeurs du formulaire vivent à la racine du dépôt : les fichiers générés
// peuvent être plusieurs, et se déplacer avec les valeurs saisies. Les y suivre
// laisserait des états orphelins derrière eux.
function defaultStatePath() {
  return DEFAULT_STATE_FILENAME;
}

// Où les versions précédentes rangeaient les valeurs : à côté du fichier généré.
function statePathNextTo(outputPath) {
  const outputDir = outputPath ? path.posix.dirname(outputPath) : '';
  return outputDir && outputDir !== '.' ? `${outputDir}/${DEFAULT_STATE_FILENAME}` : DEFAULT_STATE_FILENAME;
}

/**
 * Liste des fichiers du projet, quelle que soit la version du manifeste.
 * Un manifeste de version 1 ne décrivait qu'un fichier, sous `output`.
 */
function readOutputs(source) {
  const raw = Array.isArray(source.outputs)
    ? source.outputs
    : (source.output && typeof source.output === 'object' ? [source.output] : []);

  const usedIds = new Set();

  return raw
    .map((entry, index) => {
      const output = entry && typeof entry === 'object' ? entry : {};
      const outputPath = sanitizeRepoPath(output.path);
      if (!outputPath) return null;

      let id = output.id !== undefined && output.id !== null && String(output.id).trim() !== ''
        ? String(output.id).trim()
        : (index === 0 ? 'main' : `output-${index + 1}`);
      while (usedIds.has(id)) id = `${id}-${index + 1}`;
      usedIds.add(id);

      const declaredFormat = String(output.format || '').toLowerCase();
      return {
        id,
        path: outputPath,
        format: SUPPORTED_FORMATS.includes(declaredFormat)
          ? declaredFormat
          : (inferFormatFromPath(outputPath) || 'yaml'),
        keepEmpty: output.keepEmpty === true
      };
    })
    .filter(Boolean);
}

function applyDefaults(input, options = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const config = source.config && typeof source.config === 'object' ? source.config : {};
  const state = source.state && typeof source.state === 'object' ? source.state : {};
  const git = source.git && typeof source.git === 'object' ? source.git : {};

  const outputs = readOutputs(source);

  return {
    version: MANIFEST_VERSION,
    config: {
      id: config.id ? String(config.id).trim() : '',
      ref: config.ref ? String(config.ref).trim() : ''
    },
    outputs,
    state: {
      path: state.path ? sanitizeRepoPath(state.path) : defaultStatePath()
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

  const declaredVersion = Number(raw.version) || MANIFEST_VERSION;
  const manifest = applyDefaults(raw, options);
  return { manifest, errors: validate(manifest, { ...options, declaredVersion }) };
}

function validate(manifest, options = {}) {
  const errors = [];

  if (!manifest.config.id) {
    errors.push("config.id est requis : indiquez la configuration de l'application sur laquelle se base ce projet.");
  } else if (Array.isArray(options.availableConfigIds) && options.availableConfigIds.length > 0
    && !options.availableConfigIds.includes(manifest.config.id)) {
    errors.push(`config.id « ${manifest.config.id} » est inconnu de cette instance. Configurations disponibles : ${options.availableConfigIds.join(', ')}.`);
  }

  // `outputs` peut être vide : un schéma qui déclare ses sorties avec des chemins
  // dépendant des valeurs saisies ne les inscrit qu'à la première publication.
  // C'est celle-ci qui refuse de partir sans aucun fichier à écrire.

  // Un manifeste écrit par une version antérieure est relu et migré ; celui d'une
  // version plus récente décrit une structure que cette instance ne connaît pas.
  const declaredVersion = Number(options.declaredVersion) || MANIFEST_VERSION;
  if (declaredVersion > MANIFEST_VERSION) {
    errors.push(`Version de manifeste non supportée (${declaredVersion}) : version ${MANIFEST_VERSION} au plus attendue.`);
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
    '# outputs[].path   : fichier généré, relatif à la racine du dépôt',
    "#                    (relevé automatiquement quand le schéma déclare ses sorties)",
    '# state.path       : valeurs saisies dans le formulaire, rechargées à la réouverture',
    '# git.sourceBranch : branche de base du projet et cible des merge requests',
    '',
    body
  ].join('\n');
}

// Le fichier qui représente le projet : le premier déclaré.
function primaryOutput(manifest) {
  return manifest && manifest.outputs && manifest.outputs.length > 0 ? manifest.outputs[0] : null;
}

// Candidate locations for the saved form values, most specific first.
function stateCandidates(manifest) {
  const candidates = [manifest.state.path];

  // Les versions précédentes rangeaient l'état à côté du fichier généré, sous son
  // nom actuel puis sous l'ancien.
  const primary = primaryOutput(manifest);
  if (primary) {
    const beside = path.posix.dirname(primary.path);
    if (beside && beside !== '.') {
      candidates.push(`${beside}/${DEFAULT_STATE_FILENAME}`);
      candidates.push(`${beside}/${LEGACY_STATE_FILENAME}`);
    }
  }

  candidates.push(DEFAULT_STATE_FILENAME);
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
  statePathNextTo,
  applyDefaults,
  primaryOutput,
  parse,
  validate,
  dump,
  stateCandidates
};
