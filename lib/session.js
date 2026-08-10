const crypto = require('crypto');

/**
 * Stateless, encrypted session support for Git credentials.
 *
 * The credentials supplied by the user are sealed with AES-256-GCM and stored
 * in an httpOnly cookie: they never touch the server filesystem and are never
 * readable by page scripts. Because the cookie is self-contained, the feature
 * keeps working across restarts and across several replicas, provided every
 * replica shares the same SESSION_SECRET.
 */

const COOKIE_NAME = 'formatter_session';
const ALGORITHM = 'aes-256-gcm';
const KEY_SALT = 'formatter-session-v1';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

const SESSION_TTL_SECONDS = Math.max(
  60,
  parseInt(process.env.SESSION_TTL_HOURS || '8', 10) * 3600
);

let cachedKey = null;
let usingEphemeralKey = false;

function getKey() {
  if (cachedKey) return cachedKey;

  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length > 0) {
    if (secret.length < 16) {
      console.warn('[Session] SESSION_SECRET est très court : utilisez au moins 32 caractères aléatoires.');
    }
    cachedKey = crypto.scryptSync(secret, KEY_SALT, 32);
  } else {
    usingEphemeralKey = true;
    cachedKey = crypto.randomBytes(32);
    console.warn('[Session] SESSION_SECRET non défini : une clé éphémère est générée au démarrage.');
    console.warn('[Session] Les sessions Git seront invalidées à chaque redémarrage et ne fonctionneront pas avec plusieurs réplicas.');
  }
  return cachedKey;
}

function isUsingEphemeralKey() {
  getKey();
  return usingEphemeralKey;
}

// Encrypt an arbitrary payload into a URL-safe base64 string.
function seal(payload) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

// Decrypt a sealed payload. Returns null when tampered with, unreadable or expired.
function unseal(sealed) {
  if (!sealed || typeof sealed !== 'string') return null;

  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length <= IV_LENGTH + TAG_LENGTH) return null;

    const iv = raw.subarray(0, IV_LENGTH);
    const tag = raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
    const ciphertext = raw.subarray(IV_LENGTH + TAG_LENGTH);

    const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    const payload = JSON.parse(plaintext.toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) return null;

    return payload;
  } catch (e) {
    // Wrong key, truncated cookie or forged content: treat as anonymous.
    return null;
  }
}

// Minimal cookie header parser; avoids pulling in a dependency for four lines.
function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const jar = {};
  if (!header) return jar;

  header.split(';').forEach(part => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const name = part.slice(0, index).trim();
    if (!name) return;
    try {
      jar[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch (e) {
      jar[name] = part.slice(index + 1).trim();
    }
  });
  return jar;
}

// Decide whether the Secure attribute applies, honouring reverse proxies.
function shouldUseSecureCookie(req) {
  const mode = (process.env.COOKIE_SECURE || 'auto').toLowerCase();
  if (mode === 'true') return true;
  if (mode === 'false') return false;

  const forwardedProto = req.headers && req.headers['x-forwarded-proto'];
  if (forwardedProto) {
    return String(forwardedProto).split(',')[0].trim() === 'https';
  }
  return !!(req.connection && req.connection.encrypted);
}

function buildCookie(name, value, maxAgeSeconds, { secure, sameSite = 'Strict' } = {}) {
  const attributes = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite}`,
    `Max-Age=${maxAgeSeconds}`
  ];
  if (secure) attributes.push('Secure');
  return attributes.join('; ');
}

/**
 * Write a cookie without losing the ones already set on this response: a single
 * request may seal a refreshed session and drop a transient cookie at once. A
 * previous value for the same name is replaced rather than accumulated.
 */
function writeCookie(res, name, value, maxAgeSeconds, options = {}) {
  const existing = res.getHeader('Set-Cookie');
  const kept = (Array.isArray(existing) ? existing : existing ? [existing] : [])
    .filter(header => !String(header).startsWith(`${name}=`));

  res.setHeader('Set-Cookie', [...kept, buildCookie(name, value, maxAgeSeconds, options)]);
}

function setSession(req, res, payload) {
  const now = Math.floor(Date.now() / 1000);
  const sealed = seal({ ...payload, iat: now, exp: now + SESSION_TTL_SECONDS });
  writeCookie(res, COOKIE_NAME, sealed, SESSION_TTL_SECONDS, { secure: shouldUseSecureCookie(req) });
  return now + SESSION_TTL_SECONDS;
}

function clearSession(req, res) {
  writeCookie(res, COOKIE_NAME, '', 0, { secure: shouldUseSecureCookie(req) });
}

function readSession(req) {
  return unseal(parseCookies(req)[COOKIE_NAME]);
}

/**
 * Express middleware exposing `req.gitSession`, and a guard rejecting
 * unauthenticated calls with a machine-readable code the client uses to
 * re-open the login dialog.
 */
function attachSession(req, res, next) {
  req.gitSession = readSession(req);
  next();
}

function requireSession(req, res, next) {
  if (!req.gitSession) {
    return res.status(401).json({
      success: false,
      code: 'AUTH_REQUIRED',
      error: 'Session Git expirée ou absente. Veuillez vous reconnecter.'
    });
  }
  next();
}

module.exports = {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  seal,
  unseal,
  parseCookies,
  writeCookie,
  shouldUseSecureCookie,
  setSession,
  clearSession,
  readSession,
  attachSession,
  requireSession,
  isUsingEphemeralKey
};
