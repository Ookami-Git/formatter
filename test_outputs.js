/**
 * Sorties déclarées par un schéma (`outputs`).
 *
 * Couvre la normalisation (identifiants attribués, format déduit de l'extension),
 * la résolution sur les valeurs saisies (chemin interpolé, condition `when`, sort
 * des valeurs vides), ce que le validateur signale, et la relecture d'un
 * `.formatter.yml` écrit par la version précédente.
 */
const resolver = require('./public/lib/output-resolver');
const validator = require('./lib/schema_validator');
const manifestLib = require('./lib/manifest');

let passed = 0;
let failed = 0;

function assert(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  ✅ ${label}`);
    return;
  }
  failed++;
  console.log(`  ❌ ${label}`);
  console.log(`     attendu : ${JSON.stringify(expected)}`);
  console.log(`     obtenu  : ${JSON.stringify(actual)}`);
}

function section(title) {
  console.log(`\n📋 ${title}`);
}

/* ── Normalisation ──────────────────────────────────────────────────────── */

section('Normalisation des sorties');

const schema = {
  title: 'Application',
  outputs: [
    { id: 'deployment', path: 'apps/${app}/deployment.yaml', template: { kind: 'Deployment', name: '${app}' } },
    { name: 'Terraform', path: 'apps/${app}/vars.tfvars' },
    { path: 'apps/${app}/alerts.yaml', when: "env === 'prod'", keepEmpty: true, format: 'json' }
  ],
  fields: []
};

const normalized = resolver.normalizeOutputs(schema);
assert('identifiants attribués', normalized.map(o => o.id), ['deployment', 'output-2', 'output-3']);
assert('format déduit de l’extension', normalized.map(o => o.format), ['yaml', 'hcl', 'json']);
assert('keepEmpty par sortie', normalized.map(o => o.keepEmpty), [false, false, true]);
assert('aucune sortie implicite', normalized.every(o => o.implicit === false), true);

const implicit = resolver.normalizeOutputs({ title: 'Muet', fields: [] });
assert('schéma muet : une sortie implicite', implicit.length, 1);
assert('schéma muet : format laissé à l’interface', implicit[0].format, null);
assert('schéma muet : chemin laissé au projet', implicit[0].path, '');
assert('declaresOutputs distingue les deux',
  [resolver.declaresOutputs(schema), resolver.declaresOutputs({ title: 'x' })], [true, false]);

/* ── Résolution ─────────────────────────────────────────────────────────── */

section('Résolution sur les valeurs saisies');

const staging = resolver.resolveOutputs(schema, { app: 'paie', env: 'staging', vide: '' });
assert('chemins interpolés', staging.map(o => o.path), [
  'apps/paie/deployment.yaml',
  'apps/paie/vars.tfvars',
  'apps/paie/alerts.yaml'
]);
assert('condition when non remplie', staging.map(o => o.included), [true, true, false]);
assert('gabarit appliqué', staging[0].data, { kind: 'Deployment', name: 'paie' });
assert('valeurs vides retirées par défaut', staging[1].data, { app: 'paie', env: 'staging' });
assert('valeurs vides conservées sur demande', staging[2].data, { app: 'paie', env: 'staging', vide: '' });
assert('libellé repris du nom de fichier', staging[0].name, 'deployment.yaml');
assert('libellé explicite conservé', staging[1].name, 'Terraform');

const prod = resolver.resolveOutputs(schema, { app: 'paie', env: 'prod' });
assert('condition when remplie', prod[2].included, true);

const unresolved = resolver.resolveOutputs(schema, { app: '', env: 'prod' });
assert('interpolation vide signalée', !!unresolved[0].pathError, true);

const traversal = resolver.resolveOutputs({ outputs: [{ path: 'a/../../b.yaml' }] }, {});
assert('remontée de répertoire signalée', !!traversal[0].pathError, true);
assert('remontée de répertoire écartée du chemin', traversal[0].path, 'a/b.yaml');

const fallback = resolver.resolveOutputs({ title: 'Muet' }, { a: 1 }, {
  path: 'envs/prod/values.yaml',
  format: 'json',
  keepEmpty: true
});
assert('sortie implicite : chemin du projet', fallback[0].path, 'envs/prod/values.yaml');
assert('sortie implicite : format de l’interface', fallback[0].format, 'json');

/* ── Validation ─────────────────────────────────────────────────────────── */

section('Ce que le validateur signale');

const warnings = validator.validateYamlSchema({
  title: 'Erreurs',
  outputTemplate: { a: 1 },
  outputs: [
    { id: 'dup', filepath: 'oups.yaml', format: 'toml', when: 'env ===' },
    { id: 'dup', path: 'a.yaml' },
    { path: 'a.yaml' }
  ]
});
const said = needle => warnings.some(w => w.includes(needle));
assert('ancien contrat signalé', said('format obsolète'), true);
assert('clé inconnue signalée', said('"filepath" n\'est pas reconnue'), true);
assert('format inconnu signalé', said('format « toml » inconnu'), true);
assert('expression when invalide signalée', said('.when :'), true);
assert('identifiant en doublon signalé', said('déjà utilisé'), true);
assert('chemin en doublon signalé', said('est déjà écrit par'), true);
assert('chemin manquant signalé (plusieurs sorties)', said('path est requis'), true);

assert('sortie unique sans chemin acceptée',
  validator.validateYamlSchema({ title: 'x', outputs: [{ template: { a: 1 } }] }), []);

// Le singulier ne déclare rien : le schéma génère les valeurs brutes, et sans ce
// signalement rien ne l'explique à qui regarde l'aperçu.
const singular = validator.validateYamlSchema({
  title: 'Singulier',
  output: [{ id: 'tfvars', path: 'terraform.tfvars.json', template: { a: '${a}' } }]
});
assert('output au singulier signalé', singular.some(w => w.includes('output au singulier')), true);
assert('outputs correct : pas de signalement du singulier',
  validator.validateYamlSchema({ title: 'x', outputs: [{ path: 'a.yaml' }] })
    .some(w => w.includes('au singulier')), false);

/* ── Manifeste ──────────────────────────────────────────────────────────── */

section('Relecture d’un .formatter.yml de version 1');

const v1 = manifestLib.parse([
  'version: 1',
  'config:',
  '  id: app',
  'output:',
  '  path: envs/prod/values.yaml',
  '  format: yaml',
  '  keepEmpty: true',
  'state:',
  '  path: envs/prod/.formatter-values.yml',
  'git:',
  '  workBranch: formatter',
  '  sourceBranch: main'
].join('\n'), {});

assert('migré sans erreur', v1.errors, []);
assert('version relevée à 2', v1.manifest.version, 2);
assert('fichier unique repris dans outputs',
  v1.manifest.outputs, [{ id: 'main', path: 'envs/prod/values.yaml', format: 'yaml', keepEmpty: true }]);
assert('état conservé là où il était', v1.manifest.state.path, 'envs/prod/.formatter-values.yml');
assert('anciens emplacements toujours cherchés',
  manifestLib.stateCandidates(v1.manifest).includes('envs/prod/.formatter-abstract-values.yml'), true);

const fresh = manifestLib.applyDefaults({ config: { id: 'app' }, outputs: [{ path: 'a/b.json' }] });
assert('état à la racine par défaut', fresh.state.path, '.formatter-values.yml');
assert('format déduit de l’extension', fresh.outputs[0].format, 'json');
assert('relevé vide accepté', manifestLib.validate(manifestLib.applyDefaults({ config: { id: 'app' } })), []);
assert('version future refusée',
  manifestLib.parse('version: 99\nconfig:\n  id: app\n', {}).errors.length, 1);

/* ── Bilan ──────────────────────────────────────────────────────────────── */

console.log('\n' + '─'.repeat(50));
console.log(`Résultat : ${passed} test(s) réussi(s), ${failed} échec(s)`);
if (failed > 0) {
  console.log('❌ Des tests ont échoué.');
  process.exit(1);
}
console.log('✅ Tous les tests sont passés !');
