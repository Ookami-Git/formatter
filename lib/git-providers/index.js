const gitlab = require('./gitlab');

/**
 * Provider registry. Adding GitHub later means dropping a module next to
 * gitlab.js exposing the same surface and registering it here — no caller
 * outside this folder knows which forge it is talking to.
 */
const IMPLEMENTATIONS = {
  gitlab
};

function getImplementation(type) {
  const impl = IMPLEMENTATIONS[String(type || '').toLowerCase()];
  if (!impl) {
    throw new Error(`Type de forge Git non supporté : « ${type} ». Types disponibles : ${Object.keys(IMPLEMENTATIONS).join(', ')}.`);
  }
  return impl;
}

function supportedTypes() {
  return Object.keys(IMPLEMENTATIONS);
}

module.exports = { getImplementation, supportedTypes };
