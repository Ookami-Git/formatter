const yaml = require('js-yaml');

const manifestLib = require('./manifest');

/**
 * Ce qu'une publication écrit, et ce qu'elle retire.
 *
 * Les chemins des fichiers générés viennent du schéma, qui peut les faire
 * dépendre des valeurs saisies : c'est donc le client qui les résout et les
 * annonce. Ils sont assainis ici, un par un — un chemin qui sortirait du dépôt,
 * ou qui viserait la configuration du projet, est refusé plutôt que corrigé en
 * silence.
 *
 * `.formatter.yml` garde le relevé des fichiers du dernier commit : c'est lui qui
 * permet de retirer du dépôt une sortie qu'une condition a refermée, ou dont le
 * chemin a suivi une valeur. Sans cela, un fichier orphelin resterait derrière,
 * que plus rien ne mettrait à jour.
 */

const STATE_FILE_HEADER = [
  '# Valeurs saisies dans Dynamic Form Formatter.',
  '# Rechargées automatiquement à la réouverture du projet.',
  ''
];

function badRequest(message) {
  const error = new Error(message);
  error.code = 'BAD_REQUEST';
  return error;
}

function buildOutputFiles(manifest, requested, manifestPath) {
  const reserved = new Map([
    [manifestPath, 'la configuration du projet'],
    [manifest.state.path, 'les valeurs du formulaire']
  ]);

  const files = [];
  const seen = new Set();

  (Array.isArray(requested) ? requested : []).forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.content === undefined || entry.content === null) return;

    const label = entry.id ? `« ${entry.id} »` : `n°${index + 1}`;

    let safePath;
    try {
      safePath = manifestLib.sanitizeRepoPath(entry.path);
    } catch (e) {
      throw badRequest(`Sortie ${label} : ${e.message}`);
    }
    if (!safePath) {
      throw badRequest(`Sortie ${label} : aucun chemin de fichier.`);
    }
    if (reserved.has(safePath)) {
      throw badRequest(
        `Sortie ${label} : « ${safePath} » est réservé (${reserved.get(safePath)}). Choisissez un autre chemin.`
      );
    }
    if (seen.has(safePath)) {
      throw badRequest(`Sortie ${label} : « ${safePath} » est déjà écrit par une autre sortie.`);
    }
    seen.add(safePath);

    const format = manifestLib.SUPPORTED_FORMATS.includes(String(entry.format || '').toLowerCase())
      ? String(entry.format).toLowerCase()
      : (manifestLib.inferFormatFromPath(safePath) || 'yaml');

    files.push({
      id: entry.id ? String(entry.id).trim() : (index === 0 ? 'main' : `output-${index + 1}`),
      path: safePath,
      format,
      keepEmpty: entry.keepEmpty === true,
      content: String(entry.content)
    });
  });

  return files;
}

function stateFile(manifest, values) {
  if (!manifest.state.path || !values || typeof values !== 'object') return null;
  return {
    path: manifest.state.path,
    content: [...STATE_FILE_HEADER, yaml.dump(values, { indent: 2, noRefs: true, lineWidth: -1 })].join('\n')
  };
}

/**
 * @param {object} manifest    Manifeste en place dans la copie de travail.
 * @param {Array}  requested   Fichiers annoncés par le client : { id, path, format, keepEmpty, content }.
 * @param {object} values      Valeurs à conserver dans le fichier d'état.
 * @param {string} manifestPath Chemin de `.formatter.yml` dans le dépôt.
 * @returns {{files: Array, removals: Array<string>, outputs: Array, manifestChanged: boolean}}
 */
function planPublication(manifest, requested, values, manifestPath) {
  const outputs = buildOutputFiles(manifest, requested, manifestPath);
  const files = [...outputs];

  const state = stateFile(manifest, values);
  if (state) files.push(state);

  const writtenPaths = new Set(outputs.map(file => file.path));
  const removals = manifest.outputs
    .map(output => output.path)
    .filter(outputPath => outputPath && !writtenPaths.has(outputPath));

  // Le relevé suit ce qui vient d'être écrit. Rien à réécrire quand il ne change
  // pas : le manifeste ne doit pas apparaître dans chaque commit pour rien.
  const nextManifest = manifestLib.applyDefaults({
    ...manifest,
    outputs: outputs.map(file => ({
      id: file.id,
      path: file.path,
      format: file.format,
      keepEmpty: file.keepEmpty
    }))
  });
  const manifestContent = manifestLib.dump(nextManifest);
  const manifestChanged = outputs.length > 0 && manifestContent !== manifestLib.dump(manifest);
  if (manifestChanged) {
    files.push({ path: manifestPath, content: manifestContent });
  }

  return { files, removals, outputs, manifestChanged };
}

module.exports = {
  badRequest,
  buildOutputFiles,
  stateFile,
  planPublication
};
