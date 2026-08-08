/**
 * Sorties d'un schéma — Output Resolver
 *
 * Un schéma décrit ce qu'il produit : une liste `outputs`, chaque entrée portant
 * son fichier de destination, son format et son propre gabarit de
 * transformation. C'est le schéma qui décide où va le fichier généré, plus
 * l'utilisateur à l'ouverture d'un projet.
 *
 *   outputs:
 *     - id: cluster                                  # clé stable (défaut : output-1)
 *       name: "Cluster RKE2"                         # libellé de l'onglet d'aperçu
 *       path: "clusters/${project_code}/cluster.json" # interpolable, dossiers créés
 *       format: json                                 # défaut : déduit de l'extension
 *       keepEmpty: false                             # sort des valeurs vides
 *       when: "environment_type === 'prod'"          # sortie générée ou non
 *       template: { ... }                            # absent : valeurs brutes du formulaire
 *
 * Ce module ne rend aucun texte : il résout les sorties en données, et chaque
 * côté les sérialise avec son propre outillage (js-yaml côté serveur, jsyaml et
 * toHCL côté navigateur).
 *
 * Chargé par le serveur (`require`) comme par le navigateur (balise `<script>`,
 * après transform-engine.js dont il consomme le moteur d'expressions).
 */

const OUTPUT_FORMATS = ['yaml', 'json', 'hcl'];

const FORMAT_BY_EXTENSION = {
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.json': 'json',
  '.tf': 'hcl',
  '.tfvars': 'hcl',
  '.hcl': 'hcl'
};

// Le moteur d'expressions vit dans transform-engine.js : requis côté serveur,
// global côté navigateur. Résolu à l'appel, pour ne dépendre d'aucun ordre de
// chargement des balises `<script>`.
function engine() {
  if (typeof require === 'function' && typeof module !== 'undefined' && module.exports) {
    return require('./transform-engine.js');
  }
  return {
    transformOutput: typeof transformOutput === 'function' ? transformOutput : null,
    interpolateString: typeof interpolateString === 'function' ? interpolateString : null,
    isTruthy: typeof isTruthy === 'function' ? isTruthy : null
  };
}

function inferFormatFromPath(filePath) {
  const match = String(filePath || '').toLowerCase().match(/(\.[a-z0-9]+)$/);
  return match ? (FORMAT_BY_EXTENSION[match[1]] || null) : null;
}

function basename(filePath) {
  const segments = String(filePath || '').split('/').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : '';
}

/**
 * Chemin de dépôt sûr : jamais absolu, jamais de remontée de répertoire.
 * Un segment vide — laissé par une interpolation qui n'a rien donné — est
 * signalé plutôt que recollé en silence : le fichier irait ailleurs que là où
 * le schéma le demande.
 */
function sanitizeOutputPath(value) {
  const normalized = String(value === null || value === undefined ? '' : value)
    .replace(/\\/g, '/')
    .trim()
    .replace(/^\/+/, '');

  if (!normalized) return { path: '', errors: [] };

  const errors = [];
  const segments = [];

  normalized.split('/').forEach((segment, index, all) => {
    const trimmed = segment.trim();
    if (trimmed === '' ) {
      // Un `//` en fin de chaîne n'est qu'une coquetterie d'écriture ; au milieu,
      // c'est un morceau de chemin qui manque.
      if (index < all.length - 1) errors.push('un morceau du chemin est vide');
      return;
    }
    if (trimmed === '.') return;
    if (trimmed === '..') {
      errors.push('la remontée de répertoire (..) est interdite');
      return;
    }
    segments.push(trimmed);
  });

  if (segments.length === 0 && errors.length === 0) {
    errors.push('le chemin est vide');
  }

  return { path: segments.join('/'), errors };
}

// Un schéma qui déclare `outputs` impose ses fichiers : ni le chemin ni le
// format ne sont demandés à l'utilisateur.
function declaresOutputs(schema) {
  return !!(schema && Array.isArray(schema.outputs) && schema.outputs.length > 0);
}

/**
 * Liste canonique des sorties d'un schéma, dans l'ordre de déclaration.
 *
 * Un schéma muet — Terraform, JSON, YAML sans `outputs` — en a une seule,
 * implicite : les valeurs brutes du formulaire, dont le format reste choisi dans
 * l'interface et le chemin fourni par le projet (`.formatter.yml`).
 *
 * @param {object} schema
 * @returns {Array<object>} sorties canoniques (jamais vide)
 */
function normalizeOutputs(schema) {
  if (!declaresOutputs(schema)) {
    return [{
      id: 'main',
      name: '',
      path: '',
      format: null,
      keepEmpty: null,
      when: null,
      template: null,
      implicit: true
    }];
  }

  const usedIds = new Set();

  return schema.outputs.map((raw, index) => {
    const entry = raw && typeof raw === 'object' ? raw : {};
    const rawPath = typeof entry.path === 'string' ? entry.path.trim() : '';

    let id = entry.id !== undefined && entry.id !== null && String(entry.id).trim() !== ''
      ? String(entry.id).trim()
      : `output-${index + 1}`;
    // Deux sorties de même identifiant rendraient le suivi des fichiers écrits
    // ambigu : le doublon est écarté ici, et signalé par le validateur.
    if (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);

    const declaredFormat = typeof entry.format === 'string' ? entry.format.trim().toLowerCase() : '';
    const format = OUTPUT_FORMATS.includes(declaredFormat)
      ? declaredFormat
      : (inferFormatFromPath(rawPath) || 'yaml');

    return {
      id,
      name: typeof entry.name === 'string' ? entry.name.trim() : '',
      path: rawPath,
      format,
      keepEmpty: entry.keepEmpty === true,
      when: (entry.when === undefined || entry.when === null || entry.when === '') ? null : entry.when,
      template: (entry.template && typeof entry.template === 'object') ? entry.template : null,
      implicit: false
    };
  });
}

/**
 * Une sortie confrontée aux valeurs saisies.
 *
 * @param {object} output Sortie canonique (cf. normalizeOutputs).
 * @param {object} values Valeurs du formulaire.
 * @param {{format?: string, keepEmpty?: boolean, path?: string}} fallback
 *        Ce que l'interface ou le projet fournissent pour une sortie implicite,
 *        qui ne porte ni format, ni chemin, ni sort des valeurs vides.
 * @returns {{id, name, path, format, keepEmpty, included, data, pathError}}
 */
function resolveOutput(output, values, fallback = {}) {
  const { transformOutput: transform, interpolateString: interpolate, isTruthy: truthy } = engine();
  const context = values && typeof values === 'object' ? values : {};

  const included = output.when === null
    ? true
    : !!(truthy ? truthy(interpolateCondition(output.when, context, interpolate)) : true);

  const rawPath = output.path
    ? (interpolate ? interpolate(output.path, context) : output.path)
    : (fallback.path || '');
  const { path: safePath, errors } = sanitizeOutputPath(rawPath);

  let data = context;
  if (output.template && transform) {
    data = transform(context, output.template);
  }

  const keepEmpty = output.keepEmpty === null
    ? fallback.keepEmpty === true
    : output.keepEmpty === true;
  if (!keepEmpty) {
    data = pruneEmpty(data);
  }

  const format = output.format || fallback.format || inferFormatFromPath(safePath) || 'yaml';

  return {
    id: output.id,
    name: output.name || basename(safePath) || `Sortie ${output.id}`,
    path: safePath,
    format,
    keepEmpty,
    included,
    // La condition telle qu'écrite dans le schéma : l'interface l'affiche pour
    // dire *pourquoi* un fichier n'est pas généré, plutôt que de constater qu'il
    // ne l'est pas.
    when: output.when,
    data,
    // Sortie non déclarée par le schéma : le format et le chemin viennent
    // d'ailleurs, et l'interface le montre différemment.
    implicit: output.implicit === true,
    // Un fichier issu d'un gabarit ne se relit pas : ce qui l'a produit doit
    // être conservé à côté pour rouvrir le formulaire dessus.
    hasTemplate: !!output.template,
    // Chemin inexploitable : le fichier ne peut pas être écrit là où le schéma
    // le demande, et rien ne sera publié sans que l'utilisateur le sache.
    pathError: errors.length > 0 ? errors.join(', ') : null
  };
}

// `when` accepte un booléen, un nom de champ, une expression : c'est déjà le
// contrat de `$if` dans le moteur de template, réutilisé tel quel.
function interpolateCondition(condition, context, interpolate) {
  if (typeof condition === 'boolean') return condition;
  if (typeof condition === 'number') return condition !== 0;
  if (typeof condition !== 'string') return true;

  const expression = condition.includes('${') ? condition : `\${${condition}}`;
  return interpolate ? interpolate(expression, context) : true;
}

function resolveOutputs(schema, values, fallback = {}) {
  return normalizeOutputs(schema).map(output => resolveOutput(output, values, fallback));
}

/**
 * Retire les clés sans valeur — chaîne vide, null, tableau ou objet vide.
 * Le pendant du réglage « valeurs vides » de l'interface, appliqué par sortie.
 */
function pruneEmpty(value) {
  if (Array.isArray(value)) {
    return value
      .map(item => (item && typeof item === 'object' ? pruneEmpty(item) : item))
      .filter(item => item !== undefined && item !== null && item !== '');
  }

  if (value && typeof value === 'object') {
    const cleaned = {};
    for (const [key, raw] of Object.entries(value)) {
      if (raw === undefined || raw === null || raw === '') continue;
      if (Array.isArray(raw) && raw.length === 0) continue;

      if (typeof raw === 'object') {
        const prunedChild = pruneEmpty(raw);
        if (prunedChild === undefined || prunedChild === null) continue;
        if (Array.isArray(prunedChild) && prunedChild.length === 0) continue;
        if (!Array.isArray(prunedChild) && Object.keys(prunedChild).length === 0) continue;
        cleaned[key] = prunedChild;
        continue;
      }
      cleaned[key] = raw;
    }
    return cleaned;
  }

  return value;
}

// Export conditionnel : Node.js (serveur, tests) ou navigateur (global)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    OUTPUT_FORMATS,
    inferFormatFromPath,
    sanitizeOutputPath,
    declaresOutputs,
    normalizeOutputs,
    resolveOutput,
    resolveOutputs,
    pruneEmpty
  };
}
