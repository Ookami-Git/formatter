/**
 * In-process mutexes keyed by an arbitrary string.
 *
 * Used to serialize Git operations touching the same working copy: two users
 * pushing the same project at the same moment must not race on the same
 * directory.
 */
const activeLocks = new Map();

async function acquire(key) {
  while (activeLocks.has(key)) {
    await activeLocks.get(key);
  }

  let releaseLock;
  const lockPromise = new Promise(resolve => { releaseLock = resolve; });
  activeLocks.set(key, lockPromise);

  return () => {
    activeLocks.delete(key);
    releaseLock();
  };
}

// Run `fn` while holding the lock, releasing it whatever happens.
async function withLock(key, fn) {
  const release = await acquire(key);
  try {
    return await fn();
  } finally {
    release();
  }
}

module.exports = { acquire, withLock };
