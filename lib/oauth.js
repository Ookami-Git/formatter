const crypto = require('crypto');

const session = require('./session');
const providersConfig = require('./providers-config');
const { getImplementation } = require('./git-providers');
const { redactSecrets } = require('./git-secrets');

/**
 * « Se connecter avec la forge » : autorisation OAuth 2.0, code + PKCE.
 *
 * L'utilisateur n'a plus de jeton à créer ni à coller : il s'authentifie sur sa
 * forge, qui le renvoie ici avec un code, échangé côté serveur contre un jeton
 * d'accès. Ce jeton prend exactement la place d'un jeton personnel dans la
 * session scellée — même forme `api` / `git` — de sorte que rien d'autre dans
 * l'application ne sait par quel moyen l'utilisateur s'est connecté.
 *
 * Aucun état n'est gardé côté serveur entre les deux étapes : la vérification
 * anti-rejeu et le secret PKCE voyagent dans un cookie chiffré éphémère, ce qui
 * laisse le flux fonctionner derrière plusieurs réplicas.
 *
 * Les points d'appel de la forge (autoriser, échanger, rafraîchir, révoquer)
 * appartiennent au module de la forge : ajouter GitHub ne touche pas ce fichier.
 */

const TRANSIENT_COOKIE = 'formatter_oauth';
// Le temps de s'authentifier sur la forge, double authentification comprise.
const TRANSIENT_TTL_SECONDS = 600;
// Marge avant expiration du jeton d'accès : rafraîchir plus tôt évite qu'une
// requête longue (clone, publication) se fasse refuser en cours de route.
const REFRESH_MARGIN_SECONDS = 120;
// Un jeton de rafraîchissement est à usage unique. Une requête partie avant que
// le navigateur reçoive le cookie renouvelé arrive avec l'ancien : pendant ce
// délai, elle reçoit la session issue du même échange au lieu d'un refus.
const REUSE_GRACE_MS = 60000;

// Échanges en cours et échanges récents, par empreinte du jeton présenté.
// Rien n'est écrit sur disque : ces deux caches ne survivent pas au processus.
const inFlight = new Map();
const recent = new Map();

class OAuthError extends Error {}

/* ------------------------------------------------------------------ *
 * Adresse de retour
 * ------------------------------------------------------------------ */

function firstHeader(req, name) {
  const value = req.headers && req.headers[name];
  if (!value) return null;
  return String(value).split(',')[0].trim() || null;
}

/**
 * Adresse publique de l'application, telle que la forge doit la rappeler.
 * Derrière un ingress, l'en-tête de transfert dit la vérité ; `PUBLIC_BASE_URL`
 * la fixe quand la chaîne de proxys ne la transmet pas.
 */
function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');

  const proto = firstHeader(req, 'x-forwarded-proto')
    || (req.connection && req.connection.encrypted ? 'https' : 'http');
  const host = firstHeader(req, 'x-forwarded-host') || firstHeader(req, 'host') || 'localhost';
  return `${proto}://${host}`;
}

function redirectUriFor(req, provider) {
  return provider.oauth.redirectUri || `${publicBaseUrl(req)}/api/auth/oauth/callback`;
}

/**
 * Où renvoyer l'utilisateur après la connexion. Seule une adresse interne est
 * acceptée : une valeur venue de la requête ne doit pas pouvoir faire de
 * l'application un tremplin vers un autre site.
 */
function sanitizeReturnTo(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  // Caractères de contrôle : une fin de ligne dans un en-tête « Location »
  // serait une injection, et aucune adresse légitime n'en contient.
  if (raw.split('').some(character => character.charCodeAt(0) < 32)) return '/';
  return raw;
}

/* ------------------------------------------------------------------ *
 * Étape 1 : redirection vers la forge
 * ------------------------------------------------------------------ */

function providerContext(provider) {
  return { baseUrl: provider.baseUrl, ignoreSsl: provider.ignoreSsl, api: null };
}

// Preuve de possession (PKCE) : le secret reste ici, seule son empreinte part.
function createPkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function writeTransient(req, res, payload) {
  const now = Math.floor(Date.now() / 1000);
  session.writeCookie(
    res,
    TRANSIENT_COOKIE,
    session.seal({ ...payload, exp: now + TRANSIENT_TTL_SECONDS }),
    TRANSIENT_TTL_SECONDS,
    {
      secure: session.shouldUseSecureCookie(req),
      // Le retour depuis la forge est une navigation venue d'un autre site :
      // « Strict » empêcherait le navigateur d'envoyer ce cookie.
      sameSite: 'Lax'
    }
  );
}

function clearTransient(req, res) {
  session.writeCookie(res, TRANSIENT_COOKIE, '', 0, {
    secure: session.shouldUseSecureCookie(req),
    sameSite: 'Lax'
  });
}

/**
 * Prépare la demande d'autorisation et rend l'adresse de la forge où envoyer
 * l'utilisateur.
 */
function beginLogin(req, res, provider, returnTo) {
  const impl = getImplementation(provider.type);
  const { verifier, challenge } = createPkce();
  const state = crypto.randomBytes(16).toString('base64url');
  const redirectUri = redirectUriFor(req, provider);

  writeTransient(req, res, {
    provider: provider.id,
    state,
    verifier,
    redirectUri,
    returnTo: sanitizeReturnTo(returnTo)
  });

  return impl.oauth.authorizeUrl(providerContext(provider), {
    clientId: provider.oauth.clientId,
    redirectUri,
    state,
    codeChallenge: challenge,
    scopes: provider.oauth.scopes
  });
}

/* ------------------------------------------------------------------ *
 * Étape 2 : retour de la forge
 * ------------------------------------------------------------------ */

function buildSessionPayload(provider, tokens, user) {
  const now = Math.floor(Date.now() / 1000);
  return {
    provider: provider.id,
    user,
    api: { type: 'bearer', token: tokens.accessToken },
    // Git s'authentifie avec le jeton OAuth comme mot de passe de « oauth2 »,
    // exactement comme avec un jeton personnel.
    git: { username: 'oauth2', secret: tokens.accessToken },
    oauth: { refresh: tokens.refreshToken, accessExp: now + tokens.expiresIn }
  };
}

/**
 * Valide le retour de la forge, échange le code et ouvre la session.
 * @returns {Promise<{provider: object, user: object, returnTo: string}>}
 */
async function completeLogin(req, res) {
  const pending = session.unseal(session.parseCookies(req)[TRANSIENT_COOKIE]);
  clearTransient(req, res);

  const query = req.query || {};
  if (query.error) {
    throw new OAuthError(`La forge a refusé la connexion : ${query.error_description || query.error}.`);
  }
  if (!pending) {
    throw new OAuthError("La demande de connexion a expiré ou son cookie a été perdu. Relancez la connexion depuis l'application.");
  }
  if (!query.state || query.state !== pending.state) {
    throw new OAuthError('Réponse inattendue de la forge (jeton anti-rejeu invalide) : connexion abandonnée.');
  }
  if (!query.code) {
    throw new OAuthError("Réponse incomplète de la forge : aucun code d'autorisation reçu.");
  }

  const provider = providersConfig.getProvider(pending.provider);
  if (!provider || !provider.oauth) {
    throw new OAuthError(`La forge « ${pending.provider} » n'accepte plus la connexion OAuth : prévenez l'administrateur.`);
  }

  const impl = getImplementation(provider.type);
  const ctx = providerContext(provider);

  const tokens = await impl.oauth.exchangeCode(ctx, {
    clientId: provider.oauth.clientId,
    clientSecret: provider.oauth.clientSecret,
    redirectUri: pending.redirectUri,
    code: String(query.code),
    codeVerifier: pending.verifier
  });

  const user = await impl.getCurrentUser({ ...ctx, api: { type: 'bearer', token: tokens.accessToken } });

  session.setSession(req, res, buildSessionPayload(provider, tokens, user));

  return { provider, user, returnTo: sanitizeReturnTo(pending.returnTo) };
}

/* ------------------------------------------------------------------ *
 * Renouvellement silencieux
 * ------------------------------------------------------------------ */

function fingerprint(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function pruneRecent() {
  const cutoff = Date.now() - REUSE_GRACE_MS;
  recent.forEach((entry, key) => {
    if (entry.at < cutoff) recent.delete(key);
  });
}

async function renew(provider, refreshToken, user) {
  const impl = getImplementation(provider.type);
  const tokens = await impl.oauth.refresh(providerContext(provider), {
    clientId: provider.oauth.clientId,
    clientSecret: provider.oauth.clientSecret,
    refreshToken,
    redirectUri: provider.oauth.redirectUri || undefined
  });

  // La forge renvoie un nouveau jeton de rafraîchissement : sans lui, la session
  // ne pourrait plus être prolongée qu'une fois.
  return buildSessionPayload(provider, {
    ...tokens,
    refreshToken: tokens.refreshToken || refreshToken
  }, user);
}

function adopt(req, res, payload) {
  const expiresAt = session.setSession(req, res, payload);
  req.gitSession = { ...payload, exp: expiresAt };
}

/**
 * Rafraîchit le jeton d'accès quand il arrive à expiration, avant que la requête
 * ne s'en serve. Un refus définitif de la forge referme la session : les routes
 * répondent alors `AUTH_REQUIRED` et l'interface propose de se reconnecter — un
 * clic, sans rien à ressaisir.
 */
async function ensureFreshSession(req, res) {
  const current = req.gitSession;
  if (!current || !current.oauth || !current.oauth.refresh) return;

  const now = Math.floor(Date.now() / 1000);
  if (current.oauth.accessExp && current.oauth.accessExp - now > REFRESH_MARGIN_SECONDS) return;

  const provider = providersConfig.getProvider(current.provider);
  // Déclaration modifiée depuis la connexion : laisser la forge trancher.
  if (!provider || !provider.oauth) return;

  const key = fingerprint(current.oauth.refresh);
  pruneRecent();

  const known = recent.get(key);
  if (known) return adopt(req, res, known.payload);

  // Le navigateur envoie plusieurs requêtes de front : un seul échange pour
  // toutes, sinon la première invaliderait les autres.
  let pending = inFlight.get(key);
  if (!pending) {
    pending = renew(provider, current.oauth.refresh, current.user)
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }

  try {
    const payload = await pending;
    recent.set(key, { payload, at: Date.now() });
    adopt(req, res, payload);
  } catch (error) {
    const who = current.user ? `@${current.user.username}` : 'session inconnue';
    console.warn(`[OAuth] Renouvellement refusé (${who}) : ${redactSecrets(error.message, [current.oauth.refresh])}`);
    session.clearSession(req, res);
    req.gitSession = null;
  }
}

function refreshMiddleware(req, res, next) {
  ensureFreshSession(req, res)
    .catch(error => {
      // Un incident réseau ne doit pas bloquer la requête : elle tentera avec le
      // jeton en place, et la forge dira si elle l'accepte encore.
      console.warn('[OAuth] Renouvellement impossible :', redactSecrets(error.message));
    })
    .then(() => next());
}

/**
 * Révoque le jeton d'une session OAuth à la déconnexion : le cookie disparaît de
 * toute façon, mais le jeton resterait valable des heures côté forge.
 */
async function revokeSession(gitSession) {
  if (!gitSession || !gitSession.oauth) return;

  const provider = providersConfig.getProvider(gitSession.provider);
  if (!provider || !provider.oauth) return;

  const impl = getImplementation(provider.type);
  if (!impl.oauth.revoke) return;

  const token = gitSession.oauth.refresh || (gitSession.api && gitSession.api.token);
  if (!token) return;

  await impl.oauth.revoke(providerContext(provider), {
    clientId: provider.oauth.clientId,
    clientSecret: provider.oauth.clientSecret,
    token
  });
}

/* ------------------------------------------------------------------ *
 * Page de retour
 * ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

/**
 * Page rendue au retour de la forge.
 *
 * Le succès est une page qui se remplace elle-même par l'application : la
 * redirection est ainsi déclenchée depuis notre propre origine, ce qu'exige le
 * cookie de session (`SameSite=Strict`) pour être renvoyé aussitôt.
 */
function renderResultPage({ ok, message, returnTo }) {
  const target = sanitizeReturnTo(returnTo);
  const title = ok ? 'Connexion réussie' : 'Connexion impossible';

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #16181d; color: #e6e8ee;
         font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  .card { max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.15rem; font-weight: 600; margin: 0 0 .75rem; }
  p { margin: 0 0 1.25rem; line-height: 1.5; color: #a8adbb; }
  a { display: inline-block; padding: .55rem 1.1rem; border-radius: 6px;
      background: #4f7cff; color: #fff; text-decoration: none; font-weight: 500; }
</style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="${escapeHtml(target)}">Revenir à l'application</a>
  </div>
  ${ok ? `<script>window.location.replace(${JSON.stringify(target)});</script>` : ''}
</body>
</html>`;
}

module.exports = {
  OAuthError,
  TRANSIENT_COOKIE,
  publicBaseUrl,
  redirectUriFor,
  sanitizeReturnTo,
  beginLogin,
  completeLogin,
  refreshMiddleware,
  revokeSession,
  renderResultPage
};
