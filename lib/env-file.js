const fs = require('fs');
const path = require('path');

/**
 * Minimal `.env` loader for local runs (outside Docker / Kubernetes).
 *
 * In an image or a cluster the configuration arrives through real environment
 * variables; on a developer machine, exporting a dozen of them before every
 * `npm start` is impractical. This module reads a plain key/value file and
 * fills in only the variables that are *not* already defined, so a real
 * environment variable always wins and the file can never alter a deployment.
 *
 * No dependency is added: the format is a small, documented subset of dotenv
 * (comments, `export` prefix, quoted and multi-line quoted values).
 *
 * The file holds tokens and SESSION_SECRET: it stays git-ignored and is never
 * copied into the image (see .gitignore / .dockerignore).
 */

const ROOT_DIR = path.join(__dirname, '..');

// Searched in order; the first existing file wins. `.env.local` first so a
// personal override can sit next to a shared `.env`.
const DEFAULT_CANDIDATES = ['.env.local', '.env'];

const KEY_VALUE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;
const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

let loaded = null;

// Position of the closing quote, ignoring the ones escaped with a backslash.
function indexOfClosingQuote(text, quote) {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return -1;
}

function unescape(value) {
  return value.replace(/\\([nrtbf"'`\\$])/g, (match, char) => ESCAPES[char] || char);
}

/**
 * Parse the file content into an ordered list of [key, value] pairs.
 * Duplicate keys are kept in order; the last one wins on assignment.
 */
function parse(content) {
  const entries = [];
  const lines = content.replace(/^﻿/, '').split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = line.match(KEY_VALUE);
    if (!match) {
      console.warn(`[Env] Ligne ${i + 1} ignorée (format attendu : CLE=valeur).`);
      continue;
    }

    const key = match[1];
    const rest = match[2];
    const quote = rest[0] === '"' || rest[0] === "'" || rest[0] === '`' ? rest[0] : null;

    if (!quote) {
      // Unquoted: an inline comment starts at the first ` #`.
      entries.push([key, rest.replace(/\s+#.*$/, '').trim()]);
      continue;
    }

    // Quoted: may span several lines, which keeps a pretty-printed
    // GIT_PROVIDERS_JSON readable in the file.
    let value = '';
    let chunk = rest.slice(1);
    let closed = false;

    while (true) {
      const end = indexOfClosingQuote(chunk, quote);
      if (end >= 0) {
        value += chunk.slice(0, end);
        closed = true;
        break;
      }
      value += chunk + '\n';
      i++;
      if (i >= lines.length) break;
      chunk = lines[i];
    }

    if (!closed) {
      console.warn(`[Env] Valeur de « ${key} » non terminée : guillemet ${quote} manquant.`);
    }
    // Single quotes stay literal, like in a shell.
    entries.push([key, quote === "'" ? value : unescape(value)]);
  }

  return entries;
}

function resolveFile(explicitPath) {
  const candidates = explicitPath
    ? [explicitPath]
    : DEFAULT_CANDIDATES.map(name => path.join(ROOT_DIR, name));

  for (const candidate of candidates) {
    const resolved = path.resolve(ROOT_DIR, candidate);
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch (e) {
      // Missing file: try the next candidate.
    }
  }
  return null;
}

/**
 * Load the file into process.env.
 *
 * @param {object} [options]
 * @param {string} [options.path]     Explicit file, defaults to ENV_FILE then .env.local / .env
 * @param {boolean} [options.override] Let the file win over the real environment (default: false)
 * @param {boolean} [options.quiet]    Do not log the summary line
 * @returns {{file: string|null, applied: string[], skipped: string[]}}
 */
function load(options = {}) {
  const explicit = options.path || process.env.ENV_FILE;
  const file = resolveFile(explicit);

  if (!file) {
    if (explicit) {
      console.warn(`[Env] Fichier « ${explicit} » introuvable : variables d'environnement seules.`);
    }
    return (loaded = { file: null, applied: [], skipped: [] });
  }

  let entries;
  try {
    entries = parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`[Env] Lecture de ${file} impossible :`, e.message);
    return (loaded = { file: null, applied: [], skipped: [] });
  }

  const applied = [];
  const skipped = [];

  for (const [key, value] of entries) {
    // A variable already present in the real environment is authoritative:
    // `PORT=4000 npm start` and a Docker `-e` keep the upper hand.
    if (!options.override && Object.prototype.hasOwnProperty.call(process.env, key)) {
      if (!skipped.includes(key)) skipped.push(key);
      continue;
    }
    process.env[key] = value;
    if (!applied.includes(key)) applied.push(key);
  }

  if (!options.quiet) {
    // Keys only, never values: the file holds tokens and SESSION_SECRET.
    console.log(`[Env] ${applied.length} variable(s) chargée(s) depuis ${path.relative(ROOT_DIR, file) || file}` +
      (applied.length ? ` : ${applied.join(', ')}` : ''));
    if (skipped.length) {
      console.log(`[Env] ${skipped.length} variable(s) déjà définies dans l'environnement, non écrasées : ${skipped.join(', ')}`);
    }
  }

  return (loaded = { file, applied, skipped });
}

module.exports = { load, parse, ROOT_DIR, get result() { return loaded; } };
