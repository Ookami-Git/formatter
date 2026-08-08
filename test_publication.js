/**
 * Publication multi-fichiers, sur un dépôt Git local.
 *
 * Vérifie ce que le serveur fait vraiment d'une liste de sorties : écriture de
 * plusieurs fichiers dans un même commit, retrait de ceux qui quittent le projet
 * (condition refermée, chemin déplacé par un changement de valeurs), et relevé
 * tenu à jour dans `.formatter.yml`.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const manifestLib = require('./lib/manifest');
const publication = require('./lib/publication');
const workspace = require('./lib/workspace');
const MANIFEST_PATH = '.formatter.yml';

let failures = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures++;
  console.log(`${ok ? '✔' : '✘'} ${label}`);
  if (!ok) {
    console.log('   attendu :', JSON.stringify(expected));
    console.log('   obtenu  :', JSON.stringify(actual));
  }
}

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// ── Dépôt distant local, avec une branche source ────────────────────────────
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'formatter-pub-'));
const remote = path.join(base, 'remote.git');
const seed = path.join(base, 'seed');

git(['init', '--bare', '--initial-branch=main', remote]);
git(['init', '--initial-branch=main', seed]);
fs.writeFileSync(path.join(seed, 'README.md'), '# projet de test\n');
git(['add', '.'], seed);
git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'init'], seed);
git(['remote', 'add', 'origin', remote], seed);
git(['push', '-u', 'origin', 'main'], seed);

const repoUrl = remote.replace(/\\/g, '/');

async function main() {
  const ws = await workspace.open({
    providerId: 'test',
    projectId: 'groupe/projet',
    repoUrl,
    sourceBranch: 'main',
    workBranch: 'formatter',
    credentials: null
  });

  const author = { name: 'Test', email: 'test@example.invalid' };

  // ── Manifeste initial : aucun fichier encore écrit ────────────────────────
  let manifest = manifestLib.applyDefaults({
    config: { id: 'app' },
    outputs: [],
    git: { workBranch: 'formatter', sourceBranch: 'main' }
  });
  await workspace.commitLocal(ws, {
    files: [{ path: MANIFEST_PATH, content: manifestLib.dump(manifest) }],
    message: 'chore(formatter): initialisation',
    author
  });

  // ── 1re publication : trois fichiers, deux formats ────────────────────────
  const first = publication.planPublication(manifest, [
    { id: 'deployment', path: 'apps/paie/prod/deployment.yaml', format: 'yaml', content: 'kind: Deployment\n' },
    { id: 'service', path: 'apps/paie/prod/service.yaml', format: 'yaml', content: 'kind: Service\n' },
    { id: 'terraform', path: 'apps/paie/prod/terraform.tfvars', format: 'hcl', content: 'app_name = "paie"\n' }
  ], { app_name: 'paie', environment: 'prod' }, MANIFEST_PATH);

  check('1re publication : 3 sorties', first.outputs.map(f => f.path), [
    'apps/paie/prod/deployment.yaml',
    'apps/paie/prod/service.yaml',
    'apps/paie/prod/terraform.tfvars'
  ]);
  check('1re publication : rien à retirer', first.removals, []);
  check('1re publication : relevé mis à jour', first.manifestChanged, true);
  check('1re publication : état inclus',
    first.files.some(f => f.path === '.formatter-values.yml'), true);

  const push1 = await workspace.commitAndPush(ws, {
    files: first.files,
    removals: first.removals,
    message: 'feat: première publication',
    author,
    credentials: null
  });
  check('1re publication : poussée', push1.pushed, true);

  const published = () => git(['ls-tree', '-r', '--name-only', 'formatter'], remote).trim().split('\n').sort();
  check('fichiers sur la forge', published(), [
    '.formatter-values.yml',
    '.formatter.yml',
    'README.md',
    'apps/paie/prod/deployment.yaml',
    'apps/paie/prod/service.yaml',
    'apps/paie/prod/terraform.tfvars'
  ]);

  // Le relevé est relu depuis le dépôt, comme le fera la requête suivante.
  manifest = manifestLib.parse(workspace.readFile(ws, MANIFEST_PATH), {}).manifest;
  check('relevé dans .formatter.yml', manifest.outputs.map(o => `${o.id}:${o.path}:${o.format}`), [
    'deployment:apps/paie/prod/deployment.yaml:yaml',
    'service:apps/paie/prod/service.yaml:yaml',
    'terraform:apps/paie/prod/terraform.tfvars:hcl'
  ]);

  // ── 2e publication : l'environnement change (le chemin suit), et une sortie
  //    conditionnelle disparaît ─────────────────────────────────────────────
  const second = publication.planPublication(manifest, [
    { id: 'deployment', path: 'apps/paie/staging/deployment.yaml', format: 'yaml', content: 'kind: Deployment\n' },
    { id: 'service', path: 'apps/paie/staging/service.yaml', format: 'yaml', content: 'kind: Service\n' }
  ], { app_name: 'paie', environment: 'staging' }, MANIFEST_PATH);

  check('2e publication : fichiers déplacés et orphelins retirés', second.removals.sort(), [
    'apps/paie/prod/deployment.yaml',
    'apps/paie/prod/service.yaml',
    'apps/paie/prod/terraform.tfvars'
  ]);

  const preview = await workspace.previewChanges(ws, second.files, second.removals);
  check('aperçu : modifications détectées', preview.hasChanges, true);
  check('aperçu : suppressions dans le patch',
    preview.patch.includes('a/apps/paie/prod/deployment.yaml'), true);
  check('aperçu : copie de travail restaurée',
    workspace.readFile(ws, 'apps/paie/prod/deployment.yaml') !== null, true);

  await workspace.commitAndPush(ws, {
    files: second.files,
    removals: second.removals,
    message: 'feat: passage en staging',
    author,
    credentials: null
  });

  check('fichiers sur la forge après déplacement', published(), [
    '.formatter-values.yml',
    '.formatter.yml',
    'README.md',
    'apps/paie/staging/deployment.yaml',
    'apps/paie/staging/service.yaml'
  ]);

  manifest = manifestLib.parse(workspace.readFile(ws, MANIFEST_PATH), {}).manifest;
  check('relevé après déplacement', manifest.outputs.map(o => o.path), [
    'apps/paie/staging/deployment.yaml',
    'apps/paie/staging/service.yaml'
  ]);

  // ── 3e publication : rien ne change ──────────────────────────────────────
  const third = publication.planPublication(manifest, [
    { id: 'deployment', path: 'apps/paie/staging/deployment.yaml', format: 'yaml', content: 'kind: Deployment\n' },
    { id: 'service', path: 'apps/paie/staging/service.yaml', format: 'yaml', content: 'kind: Service\n' }
  ], { app_name: 'paie', environment: 'staging' }, MANIFEST_PATH);
  check('publication à vide : relevé inchangé', third.manifestChanged, false);
  const idle = await workspace.commitAndPush(ws, {
    files: third.files, removals: third.removals, message: 'noop', author, credentials: null
  });
  check('publication à vide : rien de poussé', idle.pushed, false);

  // ── Chemins refusés ──────────────────────────────────────────────────────
  const refused = (entry) => {
    try {
      publication.planPublication(manifest, [entry], null, MANIFEST_PATH);
      return 'accepté';
    } catch (e) {
      return e.code;
    }
  };
  check('refus : remontée de répertoire',
    refused({ id: 'x', path: '../ailleurs.yaml', content: 'a' }), 'BAD_REQUEST');
  check('refus : chemin absolu ramené dans le dépôt',
    publication.planPublication(manifest, [{ id: 'x', path: '/etc/passwd', content: 'a' }], null, MANIFEST_PATH)
      .outputs[0].path, 'etc/passwd');
  check('refus : écriture sur .formatter.yml',
    refused({ id: 'x', path: '.formatter.yml', content: 'a' }), 'BAD_REQUEST');
  check('refus : écriture sur le fichier de valeurs',
    refused({ id: 'x', path: '.formatter-values.yml', content: 'a' }), 'BAD_REQUEST');
  check('refus : sortie sans chemin', refused({ id: 'x', path: '', content: 'a' }), 'BAD_REQUEST');

  const duplicate = () => {
    try {
      publication.planPublication(manifest, [
        { id: 'a', path: 'apps/x.yaml', content: 'a' },
        { id: 'b', path: 'apps/x.yaml', content: 'b' }
      ], null, MANIFEST_PATH);
      return 'accepté';
    } catch (e) {
      return e.code;
    }
  };
  check('refus : deux sorties au même chemin', duplicate(), 'BAD_REQUEST');

  await workspace.removeAll({ providerId: 'test', projectId: 'groupe/projet' });
  fs.rmSync(base, { recursive: true, force: true });

  console.log(failures === 0 ? '\nTout est vert.' : `\n${failures} vérification(s) en échec.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
