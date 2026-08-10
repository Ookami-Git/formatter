const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const { redactSecrets } = require('./git-secrets');

/**
 * Journal local des modifications : qui a changé quoi, et quand.
 *
 * Une ligne JSON par événement, dans un fichier par jour
 * (`git-repos/audit/AAAA-MM-JJ.jsonl`). Le format ligne à ligne est choisi pour
 * ce qu'il permet ici : l'écriture est un simple ajout en fin de fichier — donc
 * sans lecture ni réécriture, et sans verrou à tenir entre deux requêtes — et un
 * fichier tronqué par un arrêt brutal ne coûte que sa dernière ligne.
 *
 * Le journal vit à côté des copies de travail et non dedans : une copie locale
 * est jetable (`/api/git/workspace/delete`, reclonage), le relevé de ce qui a
 * été fait ne l'est pas.
 *
 * Ce qui y entre :
 *  - `field.set` / `document.set` : les valeurs saisies, au fil de l'édition
 *    partagée (lib/realtime.js) ;
 *  - `project.*` : initialisation, paramètres, resynchronisation, suppression de
 *    la copie locale ;
 *  - `git.push` : publication sur la forge ;
 *  - `auth.*` : ouverture et fermeture de session.
 *
 * Aucun identifiant n'y est écrit : les valeurs enregistrées passent par
 * `redactSecrets()`, qui masque les formes de jeton connues, et les routes
 * d'authentification n'y déposent que le mode de connexion.
 */

// À côté des copies de travail par défaut, ce qui suit le volume déjà monté en
// déploiement. `AUDIT_DIR` le déplace — sur un volume à part, dont la durée de
// vie n'est pas celle des clones jetables.
const AUDIT_ROOT = process.env.AUDIT_DIR
  ? path.resolve(process.env.AUDIT_DIR)
  : path.join(__dirname, '..', 'git-repos', 'audit');

// Un journal qui ne se purge jamais finit par remplir le volume : les fichiers
// plus vieux que la rétention sont supprimés au démarrage puis une fois par jour.
// `0` conserve tout, à la charge de l'administrateur.
const RETENTION_DAYS = Math.max(0, parseInt(process.env.AUDIT_RETENTION_DAYS || '30', 10) || 0);

const ENABLED = String(process.env.AUDIT_ENABLED || 'true').toLowerCase() !== 'false';

// Une valeur saisie peut être un bloc de texte entier ; le journal en garde de
// quoi reconnaître le changement, pas de quoi reconstituer le fichier.
const MAX_VALUE_CHARS = 240;

// Nombre de champs détaillés dans un événement `document.set`. Au-delà, le
// compte est conservé mais le détail est coupé : un ajout d'élément touche
// quelques chemins, un collage de document en touche des centaines.
const MAX_CHANGES = 40;

// Bornes de lecture : au plus deux semaines de fichiers, et la fin des très
// gros fichiers seulement. Le panneau montre l'activité récente, pas l'archive.
const MAX_SCAN_FILES = 14;
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

const FILE_PATTERN = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

/* ------------------------------------------------------------------ *
 * Écriture
 * ------------------------------------------------------------------ */

// Les ajouts sont sérialisés dans une chaîne de promesses : deux requêtes
// simultanées écrivent l'une après l'autre, sans jamais entrelacer deux lignes,
// et sans bloquer le fil principal comme le ferait `appendFileSync`.
let writeChain = Promise.resolve();
let rootReady = false;

// Date locale : le fichier du jour est celui que l'administrateur cherchera.
function dayStamp(date) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fileFor(date) {
  return path.join(AUDIT_ROOT, `${dayStamp(date)}.jsonl`);
}

function truncate(text) {
  const value = String(text);
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
}

/**
 * Ce qu'une valeur devient dans le journal.
 *
 * Les types natifs sont conservés — le panneau distingue `false` de `"false"` —
 * et tout le reste est rendu en JSON puis tronqué. Les chaînes traversent
 * `redactSecrets()` : rien n'empêche un formulaire de porter un champ « jeton »,
 * et le journal n'a pas à en devenir le dépôt.
 */
function summarizeValue(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  // Masquer avant de tronquer, et non l'inverse : la coupure pourrait tomber au
  // milieu d'un jeton et n'en laisser passer qu'un fragment trop court pour être
  // reconnu par le masquage.
  if (typeof value === 'string') return truncate(redactSecrets(value));
  try {
    return truncate(redactSecrets(JSON.stringify(value)));
  } catch (e) {
    return '[valeur illisible]';
  }
}

// Nombre d'entrées conservées dans une liste du détail (fichiers écrits,
// fichiers déplacés) : une publication de masse ne doit pas gonfler la ligne.
const MAX_DETAIL_ITEMS = 50;

/**
 * Le détail d'un événement, assaini de la même façon que les valeurs.
 *
 * Il porte lui aussi du texte venu de l'utilisateur — un message de commit est
 * libre et sans longueur maximale — et n'a donc pas à échapper à la troncature
 * ni à `redactSecrets()`. La descente est bornée : le détail est une structure
 * plate écrite ici même, jamais un document reçu.
 */
function summarizeDetail(detail, depth = 0) {
  if (Array.isArray(detail)) {
    if (depth >= 3) return `[${detail.length} élément(s)]`;
    const kept = detail.slice(0, MAX_DETAIL_ITEMS).map(item => summarizeDetail(item, depth + 1));
    if (detail.length > MAX_DETAIL_ITEMS) kept.push(`… ${detail.length - MAX_DETAIL_ITEMS} autre(s)`);
    return kept;
  }
  if (detail !== null && typeof detail === 'object') {
    if (depth >= 3) return summarizeValue(detail);
    const out = {};
    Object.keys(detail).forEach(key => { out[key] = summarizeDetail(detail[key], depth + 1); });
    return out;
  }
  return summarizeValue(detail);
}

function summarizeUser(user) {
  if (!user) return null;
  return {
    username: user.username || null,
    name: user.name || user.username || null
  };
}

/**
 * Chemin lisible d'un projet (`groupe/depot`), par identifiant.
 *
 * Le salon temps réel ne connaît que l'identifiant numérique du projet : c'est
 * tout ce que le navigateur lui envoie, et lui faire interroger la forge pour un
 * libellé coûterait un appel API à chaque champ modifié. Les routes qui résolvent
 * déjà le projet déposent ici son chemin (`rememberProject`), et les événements
 * du salon en héritent. Un cache mémoire suffit : il se remplit à la première
 * ouverture de projet après un redémarrage, et son absence ne fait perdre qu'un
 * libellé — jamais un événement.
 */
const projectPaths = new Map();

function rememberProject(providerId, project) {
  if (!providerId || !project || project.id === undefined || project.id === null) return;
  const label = project.path || project.label;
  if (label) projectPaths.set(`${providerId}::${project.id}`, label);
}

function summarizeProject(providerId, project) {
  if (!project) return null;
  const id = project.id !== undefined && project.id !== null ? String(project.id) : null;
  return {
    id,
    path: project.path || project.label || (id ? projectPaths.get(`${providerId}::${id}`) : null) || null
  };
}

/**
 * Événements à ne pas répéter : arrivées sur un projet, surtout.
 *
 * Recharger la page rouvre le projet, et une personne qui rafraîchit trois fois
 * n'est pas arrivée trois fois. La dernière occurrence de chaque clé est retenue
 * en mémoire, et l'événement est écarté tant que la fenêtre n'est pas écoulée.
 * Le relevé se perd au redémarrage, ce qui produit au pire une ligne de trop.
 */
const lastSeen = new Map();

function alreadyRecorded(key, windowMs) {
  const now = Date.now();

  // Purge opportuniste : les clés sont peu nombreuses (une par personne et par
  // projet) et rien ne justifie une minuterie dédiée pour les balayer.
  if (lastSeen.size > 500) {
    lastSeen.forEach((at, seen) => { if (now - at > windowMs) lastSeen.delete(seen); });
  }

  const previous = lastSeen.get(key);
  if (previous !== undefined && now - previous < windowMs) return true;

  lastSeen.set(key, now);
  return false;
}

function ensureRoot() {
  if (rootReady) return;
  fs.mkdirSync(AUDIT_ROOT, { recursive: true });
  rootReady = true;
}

/**
 * Ajouter un événement au journal.
 *
 * Volontairement sans `await` chez les appelants : une écriture de journal ne
 * doit ni retarder une réponse ni faire échouer l'action qu'elle relate. Un
 * disque plein se signale sur la sortie d'erreur, une fois par cause.
 */
function record(event) {
  if (!ENABLED || !event || !event.action) return;

  if (event.dedupe && alreadyRecorded(event.dedupe.key, event.dedupe.ms)) return;

  rememberProject(event.providerId, event.project);

  const entry = {
    at: new Date().toISOString(),
    action: event.action,
    user: summarizeUser(event.user),
    provider: event.providerId || null,
    project: summarizeProject(event.providerId, event.project),
    // Le chemin d'un champ vient du navigateur : il est traité comme le reste.
    ...(event.target !== undefined ? { target: summarizeValue(event.target) } : {}),
    ...(event.from !== undefined ? { from: summarizeValue(event.from) } : {}),
    ...(event.to !== undefined ? { to: summarizeValue(event.to) } : {}),
    // Déjà assainies par `diffDocuments`, seule source de `changes`.
    ...(event.changes ? { changes: event.changes } : {}),
    ...(event.detail ? { detail: summarizeDetail(event.detail) } : {})
  };

  const line = `${JSON.stringify(entry)}\n`;

  writeChain = writeChain
    .then(() => {
      ensureRoot();
      return fsp.appendFile(fileFor(new Date()), line, 'utf8');
    })
    .catch(error => {
      console.warn('[Audit] Événement non enregistré :', error.message);
    });
}

/**
 * Attendre que la file d'écriture soit vide.
 *
 * `record()` rend la main aussitôt : rien dans l'application n'attend le
 * journal. Ce qui veut lire ce qui vient d'être écrit — un test, un arrêt
 * propre — a besoin d'un point d'attente, et deviner un délai n'en est pas un.
 */
function flush() {
  return writeChain;
}

/**
 * Champs modifiés entre deux documents de valeurs.
 *
 * Les deux arbres sont aplatis en chemins de feuilles (`servers[0].name`), puis
 * comparés : c'est la seule manière d'exprimer ce que le protocole de verrou ne
 * dit pas — un élément ajouté, supprimé ou renommé. La forme des chemins est
 * celle des clés de verrou, pour que le panneau nomme un champ de la même façon
 * quelle que soit la route qui l'a enregistré.
 */
function flatten(value, prefix, out) {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.set(prefix, []);
      return;
    }
    value.forEach((item, index) => flatten(item, `${prefix}[${index}]`, out));
    return;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) {
      out.set(prefix, {});
      return;
    }
    keys.forEach(key => flatten(value[key], prefix ? `${prefix}.${key}` : key, out));
    return;
  }
  out.set(prefix, value);
}

function diffDocuments(before, after) {
  const left = new Map();
  const right = new Map();
  flatten(before || {}, '', left);
  flatten(after || {}, '', right);

  const changes = [];
  const paths = new Set([...left.keys(), ...right.keys()]);

  paths.forEach(fieldPath => {
    if (!fieldPath) return;
    const from = left.get(fieldPath);
    const to = right.get(fieldPath);
    if (JSON.stringify(from) === JSON.stringify(to)) return;

    changes.push({
      path: fieldPath,
      ...(left.has(fieldPath) ? { from: summarizeValue(from) } : {}),
      ...(right.has(fieldPath) ? { to: summarizeValue(to) } : {})
    });
  });

  changes.sort((a, b) => a.path.localeCompare(b.path));

  return {
    total: changes.length,
    changes: changes.slice(0, MAX_CHANGES),
    truncated: Math.max(0, changes.length - MAX_CHANGES)
  };
}

/* ------------------------------------------------------------------ *
 * Lecture
 * ------------------------------------------------------------------ */

function listFiles() {
  try {
    return fs.readdirSync(AUDIT_ROOT)
      .filter(name => FILE_PATTERN.test(name))
      .sort()
      .reverse();
  } catch (e) {
    // Aucun journal encore écrit : il n'y a rien à lire, pas de panne à signaler.
    return [];
  }
}

/**
 * Lire au plus les `maxBytes` derniers octets d'un fichier.
 * La première ligne du morceau lu est écartée : rien ne garantit qu'elle est
 * entière, et une ligne JSON coupée n'est pas un événement.
 */
async function readTail(file, maxBytes) {
  const handle = await fsp.open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size <= maxBytes) {
      return { text: await handle.readFile('utf8'), complete: true };
    }
    const buffer = Buffer.alloc(maxBytes);
    await handle.read(buffer, 0, maxBytes, size - maxBytes);
    const text = buffer.toString('utf8');
    return { text: text.slice(text.indexOf('\n') + 1), complete: false };
  } finally {
    await handle.close();
  }
}

function matches(entry, filter) {
  if (filter.providerId && entry.provider !== filter.providerId) return false;
  if (filter.projectId) {
    if (!entry.project || entry.project.id !== String(filter.projectId)) return false;
  }
  return true;
}

/**
 * Les `limit` événements les plus récents, du plus récent au plus ancien.
 *
 * Sans `projectId`, tout ce qui a été enregistré : c'est ce que le panneau
 * affiche quand aucun projet n'est ouvert, et la seule vue où apparaissent les
 * connexions, qui ne se rattachent à aucun projet.
 */
async function read({ providerId, projectId, limit = 200 } = {}) {
  const wanted = Math.max(1, Math.min(1000, parseInt(limit, 10) || 200));
  const filter = { providerId, projectId };
  const entries = [];
  let partial = false;

  const files = listFiles();
  for (const name of files.slice(0, MAX_SCAN_FILES)) {
    let text;
    try {
      const tail = await readTail(path.join(AUDIT_ROOT, name), MAX_SCAN_BYTES);
      text = tail.text;
      if (!tail.complete) partial = true;
    } catch (e) {
      console.warn(`[Audit] Journal ${name} illisible : ${e.message}`);
      continue;
    }

    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;

      let entry;
      try {
        entry = JSON.parse(line);
      } catch (e) {
        // Ligne tronquée par un arrêt brutal : elle est sautée, le reste du
        // fichier reste exploitable.
        continue;
      }

      if (!matches(entry, filter)) continue;
      entries.push(entry);
      if (entries.length >= wanted) {
        return { entries, complete: false };
      }
    }
  }

  return { entries, complete: !partial && files.length <= MAX_SCAN_FILES };
}

/* ------------------------------------------------------------------ *
 * Rétention
 * ------------------------------------------------------------------ */

function purge() {
  if (RETENTION_DAYS === 0) return 0;

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - RETENTION_DAYS);
  const oldest = dayStamp(cutoff);

  let removed = 0;
  listFiles().forEach(name => {
    if (name.slice(0, 10) >= oldest) return;
    try {
      fs.unlinkSync(path.join(AUDIT_ROOT, name));
      removed += 1;
    } catch (e) {
      console.warn(`[Audit] Purge de ${name} impossible : ${e.message}`);
    }
  });

  if (removed > 0) {
    console.log(`[Audit] ${removed} journal(aux) au-delà de ${RETENTION_DAYS} jour(s) supprimé(s).`);
  }
  return removed;
}

if (ENABLED) {
  purge();
  // `unref` : la purge quotidienne ne doit pas à elle seule tenir le processus
  // en vie (scripts de test, tâches ponctuelles).
  setInterval(purge, 24 * 3600 * 1000).unref();
}

module.exports = {
  AUDIT_ROOT,
  RETENTION_DAYS,
  ENABLED,
  record,
  flush,
  read,
  purge,
  rememberProject,
  diffDocuments,
  summarizeValue
};
