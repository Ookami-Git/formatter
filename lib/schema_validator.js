/**
 * Schema and outputs validator.
 * Validates JS syntax in template expressions and ensures structural integrity of template directives.
 */

const { OUTPUT_FORMATS } = require('../public/lib/output-resolver');

// Ce qu'une entrée de `outputs` peut porter. Toute autre clé est signalée : une
// faute de frappe (`filepath`, `outputTemplate`) y serait ignorée en silence, et
// le fichier partirait ailleurs — ou sans son gabarit.
const OUTPUT_KEYS = ['id', 'name', 'path', 'format', 'keepEmpty', 'when', 'template'];

function validateYamlSchema(schema, docPrefix = '') {
  const warnings = [];
  if (!schema || typeof schema !== 'object') {
    return warnings;
  }

  // 1. Validate fields if present (general schema checks could go here)

  // 2. Validate the declared outputs
  validateOutputs(schema, warnings, docPrefix);

  return warnings;
}

/**
 * `outputs` : les fichiers que le schéma produit.
 *
 * Signale aussi ce qui ressemble à une déclaration de sorties sans en être une —
 * l'ancien contrat (`outputTemplate` / `outputFormat` à la racine) et le
 * singulier `output`. Sans cela, un tel schéma se contenterait de générer les
 * valeurs brutes du formulaire, sans rien dire : l'aperçu montre alors la liste
 * des champs saisis là où l'on attend le fichier transformé.
 */
function validateOutputs(schema, warnings, docPrefix) {
  const addWarning = (msg) => warnings.push(`${docPrefix ? `${docPrefix} ` : ''}${msg}`);

  const legacy = ['outputTemplate', 'outputFormat'].filter(key => schema[key] !== undefined);
  if (legacy.length > 0) {
    addWarning(
      `${legacy.join(' et ')} à la racine : format obsolète, plus lu. Déplacez le gabarit et le format `
      + `dans une entrée de « outputs » (path, format, template).`
    );
  }

  // `output` au singulier — le nom de la clé dans un manifeste de version 1 —
  // est la faute de frappe la plus coûteuse : le schéma paraît complet, et rien
  // de ce qu'il décrit n'est appliqué.
  if (schema.output !== undefined && schema.outputs === undefined) {
    addWarning(
      'output au singulier à la racine : la clé attendue est « outputs ». En l\'état elle n\'est pas lue, '
      + 'aucun gabarit n\'est appliqué et le fichier généré reprend les valeurs brutes du formulaire. '
      + 'Renommez « output » en « outputs ».'
    );
  }

  if (schema.outputs === undefined) return;

  if (!Array.isArray(schema.outputs)) {
    addWarning('outputs doit être un tableau de sorties.');
    return;
  }
  if (schema.outputs.length === 0) {
    addWarning('outputs est vide : aucun fichier ne serait généré.');
    return;
  }

  const seenIds = new Map();
  const seenPaths = new Map();

  schema.outputs.forEach((output, index) => {
    const context = `outputs[${index}]`;

    if (!output || typeof output !== 'object' || Array.isArray(output)) {
      addWarning(`${context} : une sortie doit être un objet (path, format, template…).`);
      return;
    }

    Object.keys(output)
      .filter(key => !OUTPUT_KEYS.includes(key))
      .forEach(key => addWarning(
        `${context} : la clé "${key}" n'est pas reconnue (attendu : ${OUTPUT_KEYS.join(', ')}).`
      ));

    const label = output.id ? `outputs[${output.id}]` : context;

    if (output.id !== undefined) {
      const id = String(output.id).trim();
      if (!id) {
        addWarning(`${context} : id vide.`);
      } else if (seenIds.has(id)) {
        addWarning(`${context} : l'identifiant « ${id} » est déjà utilisé par outputs[${seenIds.get(id)}].`);
      } else {
        seenIds.set(id, index);
      }
    }

    const declaredPath = typeof output.path === 'string' ? output.path.trim() : '';
    if (output.path !== undefined && typeof output.path !== 'string') {
      addWarning(`${label} : path doit être une chaîne de caractères.`);
    } else if (!declaredPath) {
      // Une sortie unique sans chemin reste valable : c'est le projet qui le
      // fournit (.formatter.yml). À plusieurs, il n'y a plus rien à demander.
      if (schema.outputs.length > 1) {
        addWarning(`${label} : path est requis dès que le schéma déclare plusieurs sorties.`);
      }
    } else {
      validateExpressionsInString(declaredPath, addWarning, `${label}.path`);
      if (declaredPath.startsWith('/') || /^[a-zA-Z]:/.test(declaredPath)) {
        addWarning(`${label}.path : chemin absolu refusé, il doit être relatif à la racine du dépôt.`);
      }
      if (declaredPath.split('/').some(segment => segment.trim() === '..')) {
        addWarning(`${label}.path : la remontée de répertoire (..) est interdite.`);
      }
      // Deux sorties au même endroit : la seconde écraserait la première. Un
      // chemin interpolé n'est comparable qu'à l'exécution, il est laissé de côté.
      if (!declaredPath.includes('${')) {
        if (seenPaths.has(declaredPath)) {
          addWarning(
            `${label}.path : « ${declaredPath} » est déjà écrit par outputs[${seenPaths.get(declaredPath)}].`
          );
        } else {
          seenPaths.set(declaredPath, index);
        }
      }
    }

    if (output.format !== undefined) {
      const format = String(output.format).trim().toLowerCase();
      if (!OUTPUT_FORMATS.includes(format)) {
        addWarning(`${label} : format « ${output.format} » inconnu (attendu : ${OUTPUT_FORMATS.join(', ')}).`);
      }
    }

    if (output.keepEmpty !== undefined && typeof output.keepEmpty !== 'boolean') {
      addWarning(`${label} : keepEmpty doit être un booléen.`);
    }

    if (output.when !== undefined && typeof output.when === 'string') {
      validateRawExpression(output.when, addWarning, `${label}.when`);
    }

    if (output.template !== undefined) {
      if (!output.template || typeof output.template !== 'object' || Array.isArray(output.template)) {
        addWarning(`${label} : template doit être un objet.`);
      } else {
        validateOutputTemplate(output.template, warnings, `${label}.template`, docPrefix);
      }
    }
  });
}

function validateOutputTemplate(node, warnings, contextPath, docPrefix) {
  if (node === null || node === undefined) return;
  if (typeof node === 'boolean' || typeof node === 'number') return;

  const addWarning = (msg) => {
    const fullPrefix = docPrefix ? `${docPrefix} ` : '';
    warnings.push(`${fullPrefix}${msg}`);
  };

  if (typeof node === 'string') {
    validateExpressionsInString(node, addWarning, contextPath);
    return;
  }

  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      validateOutputTemplate(item, warnings, `${contextPath}[${index}]`, docPrefix);
    });
    return;
  }

  if (typeof node === 'object') {
    const keys = Object.keys(node);
    
    // Check for unrecognized keys starting with $
    const allowedDirectives = [
      '$repeat', '$item', '$key', '$merge', '$if', '$then', '$else', '$value'
    ];
    
    for (const key of keys) {
      if (key.startsWith('$') && !allowedDirectives.includes(key)) {
        addWarning(`${contextPath} : la directive "${key}" n'est pas reconnue par le moteur de template`);
      }
    }

    // 1. Directive $repeat
    if ('$repeat' in node) {
      if (!('$item' in node)) {
        addWarning(`${contextPath} : directive $repeat présente mais directive $item manquante`);
      }
      validateRawExpression(node.$repeat, addWarning, `${contextPath}.$repeat`);
    }

    // 2. Directive $key
    if ('$key' in node) {
      if (!('$repeat' in node)) {
        addWarning(`${contextPath} : directive $key présente mais directive $repeat manquante`);
      }
      if (typeof node.$key === 'string') {
        validateExpressionsInString(node.$key, addWarning, `${contextPath}.$key`);
      }
    }

    // 3. Directive $item
    if ('$item' in node) {
      if (!('$repeat' in node)) {
        addWarning(`${contextPath} : directive $item présente mais directive $repeat manquante`);
      }
      validateOutputTemplate(node.$item, warnings, `${contextPath}.$item`, docPrefix);
    }

    // 4. Directive $merge
    if ('$merge' in node) {
      if (!Array.isArray(node.$merge)) {
        addWarning(`${contextPath} : directive $merge doit contenir un tableau de blocs`);
      } else {
        validateOutputTemplate(node.$merge, warnings, `${contextPath}.$merge`, docPrefix);
      }
    }

    // 5. Directive $if
    if ('$if' in node) {
      if (!('$then' in node)) {
        addWarning(`${contextPath} : directive $if présente mais directive $then manquante`);
      }
      validateRawExpression(node.$if, addWarning, `${contextPath}.$if`);
    }

    // 6. Directive $then
    if ('$then' in node) {
      if (!('$if' in node)) {
        addWarning(`${contextPath} : directive $then présente mais directive $if manquante`);
      }
      validateOutputTemplate(node.$then, warnings, `${contextPath}.$then`, docPrefix);
    }

    // 7. Directive $else
    if ('$else' in node) {
      if (!('$if' in node)) {
        addWarning(`${contextPath} : directive $else présente mais directive $if manquante`);
      }
      validateOutputTemplate(node.$else, warnings, `${contextPath}.$else`, docPrefix);
    }

    // 8. Directive $value
    if ('$value' in node) {
      validateRawExpression(node.$value, addWarning, `${contextPath}.$value`);
    }

    // Validate non-directive keys and values
    for (const [key, value] of Object.entries(node)) {
      if (!key.startsWith('$')) {
        // The key itself can have interpolation
        validateExpressionsInString(key, addWarning, `${contextPath}.${key} (clé)`);
        validateOutputTemplate(value, warnings, `${contextPath}.${key}`, docPrefix);
      }
    }
  }
}

function validateExpressionsInString(str, addWarning, contextPath) {
  let idx = 0;
  while (idx < str.length) {
    const startIdx = str.indexOf('${', idx);
    if (startIdx === -1) {
      break;
    }
    
    // Find the matching '}'
    let depth = 1;
    let endIdx = startIdx + 2;
    let inQuotes = false;
    let quoteChar = null;
    
    while (depth > 0 && endIdx < str.length) {
      const char = str[endIdx];
      // Escaping check inside JS block
      if ((char === '"' || char === "'" || char === '`') && str[endIdx - 1] !== '\\') {
        if (!inQuotes) {
          inQuotes = true;
          quoteChar = char;
        } else if (char === quoteChar) {
          inQuotes = false;
          quoteChar = null;
        }
      }
      
      if (!inQuotes) {
        if (char === '{') {
          depth++;
        } else if (char === '}') {
          depth--;
        }
      }
      if (depth > 0) {
        endIdx++;
      }
    }
    
    if (depth > 0) {
      addWarning(`${contextPath} : Accolade de fermeture manquante dans la chaîne "${str}"`);
      break;
    }
    
    const expr = str.substring(startIdx + 2, endIdx);
    
    // Validate JS syntax of the extracted expression
    try {
      new Function('__ctx__', `with(__ctx__){ return (${expr}); }`);
    } catch (e) {
      addWarning(`${contextPath} : Erreur de syntaxe JS dans l'expression \`\${${expr}}\` : ${e.message}`);
    }
    
    idx = endIdx + 1;
  }
}

function validateRawExpression(expr, addWarning, contextPath) {
  if (typeof expr !== 'string') return;
  
  // Try to parse/compile the raw expression as a JS expression
  try {
    new Function('__ctx__', `with(__ctx__){ return (${expr}); }`);
  } catch (e) {
    addWarning(`${contextPath} : Erreur de syntaxe JS dans l'expression \`${expr}\` : ${e.message}`);
  }
}

module.exports = {
  validateYamlSchema,
  validateOutputs
};
