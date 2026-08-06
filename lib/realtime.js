const crypto = require('crypto');

const workspace = require('./workspace');

/**
 * Real-time collaboration hub (Server-Sent Events).
 *
 * Three guarantees, deliberately modest and conflict-free:
 *  - presence: everyone sees who else has the project open;
 *  - field locking: a field being edited is read-only for the others, and its
 *    new value is broadcast when the editor leaves it;
 *  - shared draft: the room keeps the last known values document, so a change
 *    of structure (an item added, removed or renamed) reaches the others and
 *    newcomers start from the work in progress rather than from the branch.
 *
 * The draft is an accumulator, not a snapshot: a published document sets the
 * structure, and every field released afterwards is merged back at its own path.
 * Two people editing different paths therefore never overwrite one another —
 * whereas storing the last snapshot as-is would hand the newcomer a document
 * whose fields were only as fresh as their last broadcast.
 *
 * State lives in memory, and is mirrored on disk by the workspace layer so that
 * a restarted process does not throw away unpublished work. With several
 * replicas, users must land on the same instance (single replica or sticky
 * sessions) to share a room.
 */

const HEARTBEAT_MS = 25000;
const LOCK_TTL_MS = parseInt(process.env.FORMATTER_LOCK_TTL_MS || '120000', 10);
// How long an unpublished draft outlives the last participant, so that closing
// or reloading a tab never throws away work that was not pushed yet.
const DRAFT_TTL_MS = parseInt(process.env.FORMATTER_DRAFT_TTL_MS || '1800000', 10);
const SWEEP_MS = 30000;

const rooms = new Map();

function roomId(providerId, projectId, workBranch) {
  return `${providerId}::${projectId}::${workBranch}`;
}

// Stable per-user colour for the presence bubbles.
function colorFor(username) {
  const hash = crypto.createHash('md5').update(String(username || 'anon')).digest();
  return `hsl(${hash[0] * 360 / 255}, 62%, 52%)`;
}

function initials(user) {
  const source = (user.name || user.username || '?').trim();
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

// `project` porte les coordonnées ({ providerId, projectId, workBranch }) dont la
// persistance du brouillon a besoin : le salon sait ainsi à quel projet il
// appartient, sans jamais connaître le répertoire de la copie de travail.
function getRoom(id, project) {
  let room = rooms.get(id);
  if (!room) {
    room = {
      id,
      project,
      clients: new Map(),
      locks: new Map(),
      // portée → { scope, revision, values, at, by } : brouillon partagé, une
      // entrée par document du schéma (un seul, sauf YAML multi-documents).
      documents: new Map(),
      // portée → (chemin → valeur) : champs libérés depuis le dernier document
      // complet, réappliqués par-dessus le suivant.
      pendingMerges: new Map(),
      revision: 0,
      emptySince: null
    };
    rooms.set(id, room);
  }
  return room;
}

// Miroir du brouillon sur le disque, à chaque changement. L'écriture est groupée
// par la temporisation du client (une pause de frappe), pas par champ frappé.
function persistDraft(room) {
  if (!room.project || room.documents.size === 0) return;
  workspace.writeDraft(room.project, [...room.documents.values()]);
}

/**
 * Reprend le brouillon laissé sur le disque par un salon éteint.
 *
 * N'intervient que sur un salon froid : la mémoire fait autorité dès qu'elle
 * porte quelque chose, le disque n'étant qu'un filet de sécurité pour le
 * redémarrage du processus et l'expiration de `DRAFT_TTL_MS`.
 */
function restoreDraft(room) {
  if (!room.project || room.documents.size > 0 || room.restored) return;
  room.restored = true;

  const entries = workspace.readDraft(room.project);
  if (entries.length === 0) return;

  entries.forEach(entry => {
    const scope = entry.scope || 'main';
    room.documents.set(scope, { ...entry, scope });
    // Les révisions reprises doivent rester derrière celles à venir, sinon les
    // clients écarteraient les publications suivantes comme périmées.
    room.revision = Math.max(room.revision, entry.revision || 0);
  });

  console.log(`[Realtime] Brouillon repris du disque pour ${room.id} (${entries.length} document(s)).`);
}

// Clés dont la traversée sortirait du document pour atteindre la chaîne de
// prototypes. La clé de verrou vient du navigateur : elle est traitée comme une
// entrée hostile, et un chemin qui en contient une est refusé en bloc.
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// Découpe un chemin de données en segments : `servers[0].name` → ['servers', 0, 'name'].
// Même grammaire que `parsePath` côté client (public/app.js), dont les clés de
// verrou sortent. Renvoie une liste vide si le chemin est inexploitable.
function parseFieldPath(pathStr) {
  const parts = [];
  const regex = /([^.[\]]+)|\[(\d+)\]/g;
  let match;
  while ((match = regex.exec(pathStr)) !== null) {
    if (match[1] !== undefined) {
      if (FORBIDDEN_KEYS.has(match[1])) return [];
      parts.push(match[1]);
    } else if (match[2] !== undefined) {
      parts.push(parseInt(match[2], 10));
    }
  }
  return parts;
}

/**
 * Écrit une valeur dans le document, au chemin donné.
 *
 * Ne crée aucun conteneur manquant : le document publié porte déjà la structure,
 * et un chemin qui ne s'y trouve pas décrit un champ que ce document ne connaît
 * pas — le fabriquer inventerait de la structure que personne n'a demandée.
 * Renvoie vrai quand la valeur a effectivement changé.
 */
function setValueAtPath(values, pathStr, value) {
  const parts = parseFieldPath(pathStr);
  if (parts.length === 0) return false;

  let current = values;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = current[parts[i]];
    if (next === null || typeof next !== 'object') return false;
    current = next;
  }

  const leaf = parts[parts.length - 1];
  if (!Object.prototype.hasOwnProperty.call(current, leaf)) return false;
  if (JSON.stringify(current[leaf]) === JSON.stringify(value)) return false;

  current[leaf] = value;
  return true;
}

/**
 * Fusionne dans le brouillon la valeur d'un champ qu'on vient de libérer.
 *
 * C'est ce qui rend le brouillon fiable : le document publié par quelqu'un ne
 * porte ses champs qu'au dernier état qu'il en connaissait, or une valeur n'est
 * diffusée qu'à la sortie du champ. Sans cette fusion, un document publié
 * pendant que quelqu'un tape figerait la version périmée de son champ, et c'est
 * elle qui serait servie au prochain arrivant.
 *
 * La clé de verrou d'un schéma multi-documents est préfixée par sa portée
 * (`tab1.env.name`) : le préfixe est retiré, les documents étant stockés par
 * portée.
 */
function mergeFieldValue(room, scope, field, value) {
  const entry = room.documents.get(scope);
  // Aucun document publié pour cette portée : il n'y a pas de base dans laquelle
  // fusionner. En fabriquer une à partir d'un seul champ serait pire que de ne
  // rien faire — servie à un arrivant, elle viderait son formulaire.
  if (!entry) return false;

  const relative = (scope !== 'main' && field.startsWith(`${scope}.`))
    ? field.slice(scope.length + 1)
    : field;

  if (!setValueAtPath(entry.values, relative, value)) return false;

  // Retenue jusqu'au prochain document complet, qui sera publié par quelqu'un
  // qui ne connaissait peut-être pas encore cette valeur (cf. `setDocument`).
  if (!room.pendingMerges.has(scope)) room.pendingMerges.set(scope, new Map());
  room.pendingMerges.get(scope).set(relative, value);

  room.revision += 1;
  entry.revision = room.revision;
  entry.at = Date.now();
  return true;
}

function send(client, event, data) {
  try {
    client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (e) {
    // Connection already gone; the close handler performs the cleanup.
  }
}

function broadcast(room, event, data, exceptClientId = null) {
  room.clients.forEach((client, clientId) => {
    if (clientId === exceptClientId) return;
    send(client, event, data);
  });
}

// One entry per human, even when they have several tabs open.
function presenceSnapshot(room) {
  const byUser = new Map();

  room.clients.forEach(client => {
    const key = client.user.username;
    const existing = byUser.get(key);
    if (existing) {
      existing.sessions += 1;
      existing.since = Math.min(existing.since, client.joinedAt);
      return;
    }
    byUser.set(key, {
      username: client.user.username,
      name: client.user.name,
      avatarUrl: client.user.avatarUrl || null,
      initials: initials(client.user),
      color: colorFor(client.user.username),
      sessions: 1,
      since: client.joinedAt
    });
  });

  return [...byUser.values()].sort((a, b) => a.since - b.since);
}

function locksSnapshot(room) {
  return [...room.locks.entries()].map(([field, lock]) => ({
    field,
    username: lock.user.username,
    name: lock.user.name,
    color: colorFor(lock.user.username),
    at: lock.at
  }));
}

function publishPresence(room) {
  broadcast(room, 'presence', { users: presenceSnapshot(room) });
}

/**
 * Attach an SSE stream to a room. Returns the generated client id, which the
 * browser echoes back on lock/unlock calls so it can ignore its own events.
 */
function join({ req, res, providerId, projectId, workBranch, user }) {
  const id = roomId(providerId, projectId, workBranch);
  const room = getRoom(id, { providerId, projectId: String(projectId), workBranch });
  const clientId = crypto.randomBytes(12).toString('hex');

  // Salon éteint entre-temps (processus redémarré, brouillon expiré) : ce qui
  // attend sur le disque est remis en mémoire avant d'être servi ci-dessous.
  restoreDraft(room);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    // Disable buffering on nginx-style reverse proxies.
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 3000\n\n');

  const client = { res, user, joinedAt: Date.now(), clientId };
  room.clients.set(clientId, client);
  room.emptySince = null;

  send(client, 'hello', {
    clientId,
    room: id,
    you: {
      username: user.username,
      name: user.name,
      color: colorFor(user.username),
      initials: initials(user)
    },
    users: presenceSnapshot(room),
    locks: locksSnapshot(room),
    // Brouillons en cours dans le salon : l'arrivant reprend le travail non
    // publié au lieu de repartir du contenu de la branche.
    documents: [...room.documents.values()]
  });

  publishPresence(room);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (e) {
      clearInterval(heartbeat);
    }
  }, HEARTBEAT_MS);

  const cleanup = () => {
    clearInterval(heartbeat);
    leave(id, clientId);
  };

  req.on('close', cleanup);
  req.on('error', cleanup);

  return clientId;
}

function leave(id, clientId) {
  const room = rooms.get(id);
  if (!room) return;

  room.clients.delete(clientId);

  // Free every field the departing client was holding.
  const released = [];
  room.locks.forEach((lock, field) => {
    if (lock.clientId === clientId) {
      room.locks.delete(field);
      released.push(field);
    }
  });
  released.forEach(field => broadcast(room, 'unlock', { field }));

  if (room.clients.size === 0) {
    // Un salon vide sans brouillon ne sert plus à rien. Avec un brouillon, il
    // est conservé le temps de DRAFT_TTL_MS : recharger sa page ou fermer le
    // dernier onglet ne doit pas effacer un travail non publié.
    if (room.documents.size === 0) {
      rooms.delete(id);
      return;
    }
    room.emptySince = Date.now();
    return;
  }
  publishPresence(room);
}

/**
 * Claim a field. Fails when someone else already holds it, which is what the
 * client turns into a read-only input.
 */
function lockField({ providerId, projectId, workBranch, clientId, field }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return { ok: false, reason: 'ROOM_CLOSED' };

  const client = room.clients.get(clientId);
  if (!client) return { ok: false, reason: 'UNKNOWN_CLIENT' };

  const existing = room.locks.get(field);
  if (existing && existing.clientId !== clientId && (Date.now() - existing.at) < LOCK_TTL_MS) {
    return {
      ok: false,
      reason: 'ALREADY_LOCKED',
      holder: { username: existing.user.username, name: existing.user.name, color: colorFor(existing.user.username) }
    };
  }

  room.locks.set(field, { clientId, user: client.user, at: Date.now() });
  broadcast(room, 'lock', {
    field,
    username: client.user.username,
    name: client.user.name,
    color: colorFor(client.user.username)
  }, clientId);

  return { ok: true };
}

/**
 * Release a field and, when a value is supplied, hand it to the other editors.
 */
function unlockField({ providerId, projectId, workBranch, clientId, field, value, hasValue, scope }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return { ok: false, reason: 'ROOM_CLOSED' };

  const existing = room.locks.get(field);
  if (existing && existing.clientId !== clientId) {
    return { ok: false, reason: 'NOT_OWNER' };
  }
  room.locks.delete(field);

  const client = room.clients.get(clientId);
  if (hasValue && client) {
    // Le brouillon apprend la valeur à son chemin : deux personnes sur des
    // chemins différents ne s'écrasent donc jamais.
    if (mergeFieldValue(room, scope || 'main', field, value)) persistDraft(room);

    broadcast(room, 'value', {
      field,
      value,
      username: client.user.username,
      name: client.user.name,
      color: colorFor(client.user.username)
    }, clientId);
  }

  broadcast(room, 'unlock', { field }, clientId);
  return { ok: true };
}

/**
 * Replace the room's shared draft.
 *
 * The lock protocol covers a single field at a time; it cannot express "an item
 * was added" or "this instance was renamed". The whole values document is
 * therefore versioned at room level: last writer wins, which is enough because
 * a structural change is an explicit and rare action, while concurrent edits of
 * the same field are already prevented by the locks.
 *
 * `scope` isolates the documents of a multi-document YAML schema: two people can
 * sit on different tabs without overwriting each other. The revision counter is
 * shared by the whole room so it stays monotonic whatever the scope.
 *
 * The publisher's document only knows its fields as of their last broadcast, so
 * the values released since — held in `pendingMerges` — are re-applied on top of
 * it. Without that, a snapshot whose debounce fired just before somebody's blur
 * would silently revert that field in the draft, and the screens would agree
 * while the persisted draft did not.
 */
function setDocument({ providerId, projectId, workBranch, clientId, scope, values }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return { ok: false, reason: 'ROOM_CLOSED' };

  const client = room.clients.get(clientId);
  if (!client) return { ok: false, reason: 'UNKNOWN_CLIENT' };

  const documentScope = scope || 'main';

  const pending = room.pendingMerges.get(documentScope);
  if (pending) {
    // Un chemin absent du document reçu a été supprimé ou renommé par son
    // auteur : `setValueAtPath` refuse de le recréer, et la valeur est oubliée.
    pending.forEach((value, path) => setValueAtPath(values, path, value));
    room.pendingMerges.delete(documentScope);
  }

  room.revision += 1;
  const entry = {
    scope: documentScope,
    revision: room.revision,
    values,
    at: Date.now(),
    by: client.user.username
  };
  room.documents.set(documentScope, entry);
  persistDraft(room);

  broadcast(room, 'document', {
    ...entry,
    username: client.user.username,
    name: client.user.name,
    color: colorFor(client.user.username)
  }, clientId);

  return { ok: true, revision: entry.revision };
}

// Tell everyone the branch moved, so they can reload or warn the user.
function notifyPush({ providerId, projectId, workBranch, user, commit, mergeRequestUrl }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return;

  broadcast(room, 'pushed', {
    username: user.username,
    name: user.name,
    color: colorFor(user.username),
    commit: commit || null,
    mergeRequestUrl: mergeRequestUrl || null,
    at: Date.now()
  });
}

/**
 * Forget everything a room holds, and tell its participants.
 *
 * Called when the server-side working copy is deleted. The shared draft lives in
 * memory, not in the clone: leaving it in place would hand the discarded work
 * straight back to the next arrival, and the deletion would look like a no-op.
 *
 * `exceptClientId` spares the client that asked for the deletion — it already
 * knows, from the answer to its own request.
 */
function resetRoom({ providerId, projectId, workBranch, user, exceptClientId = null }) {
  const id = roomId(providerId, projectId, workBranch);
  const room = rooms.get(id);
  if (!room) return 0;

  // Ce que la réponse annoncera à l'appelant : les autres, lui exclu.
  const notified = [...room.clients.keys()].filter(id => id !== exceptClientId).length;

  const held = [...room.locks.keys()];
  room.locks.clear();
  room.documents.clear();
  room.pendingMerges.clear();
  // Toute révision émise avant la suppression est périmée : le compteur avance
  // pour qu'un document en vol ne soit pas pris pour le brouillon courant.
  room.revision += 1;

  held.forEach(field => broadcast(room, 'unlock', { field }));
  broadcast(room, 'reset', {
    username: user ? user.username : null,
    name: user ? user.name : null,
    at: Date.now()
  }, exceptClientId);

  // Le salon disparaît avec la copie, participants compris. Vider le brouillon
  // ne suffirait pas : une publication déjà en vol au moment de la suppression
  // le recréerait, et le travail supprimé attendrait le prochain arrivant. Sans
  // salon, elle est refusée (`ROOM_CLOSED`). Les flux SSE restent ouverts jusqu'à
  // ce que les navigateurs les ferment, ce que l'annonce ci-dessus déclenche.
  room.clients.clear();
  rooms.delete(id);

  return notified;
}

// Drop locks abandoned by a client that never sent its blur (tab crash, sleep),
// then forget the rooms whose draft has waited long enough for nobody.
const sweeper = setInterval(() => {
  const now = Date.now();
  rooms.forEach(room => {
    if (room.clients.size === 0) {
      if (room.emptySince && now - room.emptySince > DRAFT_TTL_MS) rooms.delete(room.id);
      return;
    }

    const expired = [];
    room.locks.forEach((lock, field) => {
      if (now - lock.at > LOCK_TTL_MS) expired.push(field);
    });
    expired.forEach(field => {
      room.locks.delete(field);
      broadcast(room, 'unlock', { field });
    });
  });
}, SWEEP_MS);

// Never hold the event loop open just for the sweeper.
if (typeof sweeper.unref === 'function') sweeper.unref();

module.exports = {
  roomId,
  join,
  leave,
  lockField,
  unlockField,
  setDocument,
  notifyPush,
  resetRoom,
  presenceSnapshot,
  colorFor
};
