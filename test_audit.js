/**
 * Journal des modifications.
 *
 * Vérifie ce que le journal retient et ce qu'il refuse de retenir : le calcul
 * des champs modifiés entre deux documents, le masquage et la troncature des
 * valeurs, le cadrage sur un projet, et la purge au-delà de la rétention.
 *
 * Le journal est dérouté vers un répertoire temporaire (`AUDIT_DIR`) : rien de
 * ce qui est écrit ici ne doit atterrir dans le journal de la machine.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formatter-audit-'));
process.env.AUDIT_DIR = root;
process.env.AUDIT_RETENTION_DAYS = '7';

const audit = require('./lib/audit');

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

async function main() {
  console.log('\n── Champs modifiés entre deux documents ────────────────────');

  const added = audit.diffDocuments({ servers: [{ name: 'a' }] }, { servers: [{ name: 'a' }, { name: 'b' }] });
  check('élément ajouté : seul le chemin neuf est retenu', added.changes, [{ path: 'servers[1].name', to: 'b' }]);

  const removed = audit.diffDocuments({ a: 1, b: 2 }, { a: 1 });
  check('clé supprimée : pas de valeur d’après', removed.changes, [{ path: 'b', from: 2 }]);

  const typed = audit.diffDocuments({ on: true, n: 1 }, { on: false, n: '1' });
  check('les types natifs sont conservés', typed.changes, [
    { path: 'n', from: 1, to: '1' },
    { path: 'on', from: true, to: false }
  ]);

  check('document identique : aucune modification', audit.diffDocuments({ a: 1 }, { a: 1 }).total, 0);

  // Un tableau vidé n'est pas la disparition de la clé : le conteneur vide est
  // une feuille à part entière, sinon un « tout supprimer » passerait inaperçu.
  const emptied = audit.diffDocuments({ list: ['x'] }, { list: [] });
  check('liste vidée', emptied.changes, [
    { path: 'list', to: '[]' },
    { path: 'list[0]', from: 'x' }
  ]);

  const many = audit.diffDocuments({}, Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [`k${String(i).padStart(2, '0')}`, i])
  ));
  check('au-delà de 40 champs : le compte reste juste', many.total, 60);
  check('… et le détail est coupé', [many.changes.length, many.truncated], [40, 20]);

  console.log('\n── Valeurs assainies ───────────────────────────────────────');

  check('jeton masqué', audit.summarizeValue('token glpat-ABCDEFGHIJKLMNOP'), 'token ***');
  check('valeur longue tronquée', audit.summarizeValue('z'.repeat(500)).length, 241);
  check('booléen conservé', audit.summarizeValue(false), false);
  check('null conservé', audit.summarizeValue(null), null);

  console.log('\n── Écriture, cadrage et lecture ────────────────────────────');

  audit.rememberProject('forge', { id: 42, path: 'infra/app' });
  audit.record({
    action: 'field.set',
    user: { username: 'alice', name: 'Alice' },
    providerId: 'forge',
    project: { id: 42 },
    target: 'servers[0].name',
    from: 'web-01',
    to: 'web-02'
  });
  audit.record({
    action: 'git.push',
    user: { username: 'bob', name: 'Bob' },
    providerId: 'forge',
    project: { id: 7, path: 'autre/projet' },
    target: 'formatter',
    detail: { message: 'jeton glpat-ABCDEFGHIJKLMNOP oublié', files: ['a.yaml'] }
  });
  const arrival = {
    action: 'project.open',
    user: { username: 'alice', name: 'Alice' },
    providerId: 'forge',
    project: { id: 42 },
    detail: { sourceBranch: 'main', workBranch: 'formatter' },
    dedupe: { key: 'open:forge:42:alice', ms: 60000 }
  };
  audit.record(arrival);
  // Rechargement de page : même personne, même projet, dans la fenêtre.
  audit.record(arrival);

  // Les écritures sont sérialisées dans une chaîne de promesses : la lecture
  // attend qu'elle soit vide plutôt que de deviner un délai.
  await audit.flush();

  const scoped = await audit.read({ providerId: 'forge', projectId: '42' });
  check('cadré sur un projet : ses seuls événements', scoped.entries.map(entry => entry.action),
    ['project.open', 'field.set']);
  check('arrivée non répétée dans la fenêtre de déduplication',
    scoped.entries.filter(entry => entry.action === 'project.open').length, 1);
  check('champ : l’état d’avant est retenu',
    [scoped.entries[1].target, scoped.entries[1].from, scoped.entries[1].to],
    ['servers[0].name', 'web-01', 'web-02']);
  check('… et le chemin du projet, appris ailleurs', scoped.entries[1].project.path, 'infra/app');

  const all = await audit.read({});
  check('sans projet : tout, plus récent en tête', all.entries.map(entry => entry.action),
    ['project.open', 'git.push', 'field.set']);
  check('tout événement porte un projet', all.entries.every(entry => !!entry.project), true);
  check('le détail est masqué lui aussi', all.entries[1].detail.message, 'jeton *** oublié');

  const limited = await audit.read({ limit: 2 });
  check('la limite est respectée', limited.entries.length, 2);

  console.log('\n── Une modification, une ligne ─────────────────────────────');

  // Les deux canaux du salon décrivent la même saisie : l'instantané complet du
  // document (débouncé) et la valeur diffusée à la sortie du champ. Le second à
  // parler n'a plus rien à dire, à condition que tous deux nomment la valeur de
  // la même façon — un champ numérique vaut 5, jamais « 5 ».
  const realtime = require('./lib/realtime');
  const sink = { writeHead() {}, write() {}, end() {} };
  const salon = { providerId: 'forge', projectId: '99', workBranch: 'formatter' };
  const clientId = realtime.join({
    req: { on() {} },
    res: sink,
    ...salon,
    user: { username: 'alice', name: 'Alice' }
  });

  // Le tout premier document d'une portée est le chargement du formulaire.
  realtime.setDocument({ ...salon, clientId, scope: 'main', values: { count: 3, name: 'web' } });

  realtime.setDocument({ ...salon, clientId, scope: 'main', values: { count: 5, name: 'web' } });
  realtime.lockField({ ...salon, clientId, field: 'count' });
  realtime.unlockField({ ...salon, clientId, field: 'count', value: 5, hasValue: true, scope: 'main' });

  await audit.flush();
  const shared = await audit.read({ providerId: 'forge', projectId: '99' });
  check('chargement du formulaire non journalisé, saisie journalisée une fois',
    shared.entries.map(entry => entry.action), ['document.set']);
  check('… avec le champ modifié', shared.entries[0].changes, [{ path: 'count', from: 3, to: 5 }]);

  // Champ vidé : l'instantané l'a déjà retiré du document, et la sortie du champ
  // n'en diffuse plus qu'une chaîne vide. Ni avant ni après : rien à raconter.
  realtime.setDocument({ ...salon, clientId, scope: 'main', values: { name: 'web' } });
  realtime.unlockField({ ...salon, clientId, field: 'count', value: '', hasValue: true, scope: 'main' });

  await audit.flush();
  const cleared = await audit.read({ providerId: 'forge', projectId: '99' });
  check('champ vidé : la suppression seule', cleared.entries.map(entry => entry.action),
    ['document.set', 'document.set']);
  check('… et rien n’est perdu', cleared.entries[0].changes, [{ path: 'count', from: 5 }]);

  // Une valeur qui change vraiment sans instantané préalable reste journalisée.
  realtime.unlockField({ ...salon, clientId, field: 'name', value: 'web-02', hasValue: true, scope: 'main' });
  await audit.flush();
  const edited = await audit.read({ providerId: 'forge', projectId: '99' });
  check('sortie de champ porteuse : elle seule journalise',
    [edited.entries[0].action, edited.entries[0].from, edited.entries[0].to],
    ['field.set', 'web', 'web-02']);

  realtime.leave(realtime.roomId(salon.providerId, salon.projectId, salon.workBranch), clientId);

  console.log('\n── Rétention ───────────────────────────────────────────────');

  const stamp = days => {
    const date = new Date();
    date.setDate(date.getDate() - days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  fs.writeFileSync(path.join(root, `${stamp(30)}.jsonl`), '{"action":"vieux"}\n');
  fs.writeFileSync(path.join(root, `${stamp(2)}.jsonl`), '{"action":"recent"}\n');
  // Un fichier qui n'est pas un journal daté n'appartient pas à la purge.
  fs.writeFileSync(path.join(root, 'notes.txt'), 'à ne pas toucher\n');

  check('purge : un seul fichier au-delà de 7 jours', audit.purge(), 1);
  check('… le récent est conservé', fs.existsSync(path.join(root, `${stamp(2)}.jsonl`)), true);
  check('… et l’intrus est ignoré', fs.existsSync(path.join(root, 'notes.txt')), true);

  // Une ligne coupée par un arrêt brutal ne doit pas emporter le reste.
  fs.appendFileSync(path.join(root, `${stamp(0)}.jsonl`), '{"action":"tronq');
  const survived = await audit.read({});
  check('ligne illisible sautée, journal toujours lu', survived.entries.length >= 3, true);

  fs.rmSync(root, { recursive: true, force: true });

  console.log(failures === 0 ? '\nTout est vert.' : `\n${failures} vérification(s) en échec.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => { console.error(err); process.exit(1); });
