const crypto = require('crypto');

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
 * State lives in memory: with several replicas, users must land on the same
 * instance (single replica or sticky sessions) to share a room.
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

function getRoom(id) {
  let room = rooms.get(id);
  if (!room) {
    room = {
      id,
      clients: new Map(),
      locks: new Map(),
      // portée → { scope, revision, values, at, by } : brouillon partagé, une
      // entrée par document du schéma (un seul, sauf YAML multi-documents).
      documents: new Map(),
      revision: 0,
      emptySince: null
    };
    rooms.set(id, room);
  }
  return room;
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
  const room = getRoom(id);
  const clientId = crypto.randomBytes(12).toString('hex');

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
function unlockField({ providerId, projectId, workBranch, clientId, field, value, hasValue }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return { ok: false, reason: 'ROOM_CLOSED' };

  const existing = room.locks.get(field);
  if (existing && existing.clientId !== clientId) {
    return { ok: false, reason: 'NOT_OWNER' };
  }
  room.locks.delete(field);

  const client = room.clients.get(clientId);
  if (hasValue && client) {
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
 */
function setDocument({ providerId, projectId, workBranch, clientId, scope, values }) {
  const room = rooms.get(roomId(providerId, projectId, workBranch));
  if (!room) return { ok: false, reason: 'ROOM_CLOSED' };

  const client = room.clients.get(clientId);
  if (!client) return { ok: false, reason: 'UNKNOWN_CLIENT' };

  const documentScope = scope || 'main';
  room.revision += 1;
  const entry = {
    scope: documentScope,
    revision: room.revision,
    values,
    at: Date.now(),
    by: client.user.username
  };
  room.documents.set(documentScope, entry);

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
  presenceSnapshot,
  colorFor
};
