/**
 * Credential scrubbing for every git interaction.
 *
 * Git is invoked either with an authenticated URL (`https://oauth2:<token>@…`)
 * or with an `http.extraHeader`, and Node echoes the whole command line in the
 * `message` (and the `stack`) of a failed `execSync` / `execFileSync`. Nothing
 * coming out of a git command may therefore reach a log, an API response or the
 * UI without passing through `redactSecrets()` first.
 */

const REDACTED = '***';

// `https://user:token@host` → `https://***@host`. A raw credential pasted into
// the URL may itself contain `@`, `:` or `/`, so the match is greedy up to the
// last `@` of the URL and stops at any character that cannot belong to it
// (whitespace, quotes). Over-masking a path that contains an `@` is an
// acceptable price for never letting half a password through.
const URL_CREDENTIALS = /(https?:\/\/)[^\s"'`<>]*@/gi;

// `-c http.extraHeader=Authorization: Basic <base64>` and API bearer headers.
const AUTH_HEADER = /(Authorization:\s*(?:Basic|Bearer)\s+)[\w+/=.~-]+/gi;

// Last-resort net for well-known token shapes, used when the secret itself is
// not known at the call site (a token echoed by the forge, pasted in a URL…).
const KNOWN_TOKEN_PATTERNS = [
  /\bgl[a-z]{2,6}-[A-Za-z0-9_-]{8,}/gi,   // GitLab: glpat-, gldt-, glrt-…
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,        // GitHub: ghp_, gho_, ghu_, ghs_, ghr_
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g
];

// Below this length a value is not credential-shaped, and blindly replacing it
// would mangle the message (a two-character "token" would match everywhere).
const MIN_SECRET_LENGTH = 4;

function collectSecrets(secrets) {
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const expanded = [];

  list.forEach(secret => {
    if (typeof secret !== 'string') return;
    const value = secret.trim();
    if (value.length < MIN_SECRET_LENGTH) return;
    expanded.push(value);
    // A secret interpolated into a URL may have been percent-encoded upstream.
    const encoded = encodeURIComponent(value);
    if (encoded !== value) expanded.push(encoded);
  });

  // Longest first, so a secret containing another one is redacted whole.
  return expanded.sort((a, b) => b.length - a.length);
}

/**
 * Strip every credential-shaped fragment from a message: the exact secrets used
 * for this command, URL userinfo, authorization headers and known token shapes.
 */
function redactSecrets(message, secrets = []) {
  if (message === undefined || message === null) return '';
  let output = typeof message === 'string' ? message : String(message);

  collectSecrets(secrets).forEach(secret => {
    output = output.split(secret).join(REDACTED);
  });

  output = output.replace(URL_CREDENTIALS, `$1${REDACTED}@`);
  output = output.replace(AUTH_HEADER, `$1${REDACTED}`);
  KNOWN_TOKEN_PATTERNS.forEach(pattern => {
    output = output.replace(pattern, REDACTED);
  });

  return output;
}

// Mask the credentials of a repository URL, for logs and user-facing labels.
function maskGitUrl(url) {
  if (!url) return '';
  return redactSecrets(url);
}

/**
 * Sanitize a failed git command in place: message, stack and captured output.
 * Returns the same error so it can be rethrown directly.
 */
function redactGitError(error, secrets = []) {
  if (!error || typeof error !== 'object') {
    return new Error(redactSecrets(error, secrets));
  }

  error.message = redactSecrets(error.message, secrets);
  if (typeof error.stack === 'string') error.stack = redactSecrets(error.stack, secrets);
  if (error.cmd) error.cmd = redactSecrets(error.cmd, secrets);
  if (error.stdout) error.stdout = redactSecrets(error.stdout.toString(), secrets);
  if (error.stderr) error.stderr = redactSecrets(error.stderr.toString(), secrets);

  return error;
}

module.exports = {
  REDACTED,
  redactSecrets,
  redactGitError,
  maskGitUrl
};
