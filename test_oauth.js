/**
 * Connexion déléguée à la forge, contre une fausse forge locale.
 *
 * Vérifie le flux complet tel que le navigateur le vit — départ, retour, session
 * ouverte — et ce qui fait la solidité de l'ensemble : la preuve PKCE réellement
 * vérifiée par la forge, l'anti-rejeu, et surtout le renouvellement d'un jeton à
 * usage unique quand plusieurs requêtes partent de front avec le même cookie.
 */
process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef';
process.env.COOKIE_SECURE = 'false';
delete process.env.PUBLIC_BASE_URL;

const crypto = require('crypto');
const http = require('http');
const express = require('express');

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

/* ── Fausse forge ─────────────────────────────────────────────────────────── */

const forge = {
  // Jeton d'accès et de rafraîchissement actuellement valables.
  access: null,
  refresh: null,
  serial: 0,
  refreshCalls: 0,
  revoked: [],
  lastExchange: null,
  // Le prochain rafraîchissement est refusé, comme une forge dont la session est
  // révoquée côté utilisateur.
  denyRefresh: false,
  accessLifetime: 60
};

function readBody(req) {
  return new Promise(resolve => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => resolve(new URLSearchParams(raw)));
  });
}

function issueTokens() {
  forge.serial++;
  forge.access = `at-${forge.serial}`;
  forge.refresh = `rt-${forge.serial}`;
  return {
    access_token: forge.access,
    refresh_token: forge.refresh,
    expires_in: forge.accessLifetime,
    token_type: 'Bearer'
  };
}

const forgeServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://forge.local');
  const json = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  if (url.pathname === '/oauth/token') {
    const form = await readBody(req);

    if (form.get('grant_type') === 'authorization_code') {
      forge.lastExchange = Object.fromEntries(form.entries());
      if (form.get('code') !== 'code-valide') return json(400, { error: 'invalid_grant' });
      return json(200, issueTokens());
    }

    forge.refreshCalls++;
    if (forge.denyRefresh) return json(400, { error: 'invalid_grant', error_description: 'session révoquée' });
    // Usage unique : présenter un jeton déjà échangé est un refus.
    if (form.get('refresh_token') !== forge.refresh) return json(400, { error: 'invalid_grant' });
    return json(200, issueTokens());
  }

  if (url.pathname === '/oauth/revoke') {
    const form = await readBody(req);
    forge.revoked.push(form.get('token'));
    return json(200, {});
  }

  if (url.pathname === '/api/v4/user') {
    if (req.headers['private-token'] === 'pat-valide') {
      return json(200, { id: 9, username: 'porteuse-de-jeton', name: 'Jeton personnel' });
    }
    if (req.headers.authorization !== `Bearer ${forge.access}`) {
      return json(401, { message: '401 Unauthorized' });
    }
    return json(200, { id: 7, username: 'tjurga', name: 'T. Jurga', email: 't@example.test' });
  }

  json(404, { message: '404 Not Found' });
});

/* ── Client minimal, avec bocal à cookies ─────────────────────────────────── */

function makeJar() {
  const jar = new Map();

  return {
    header() {
      return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    accept(response) {
      (response.headers.getSetCookie ? response.headers.getSetCookie() : []).forEach(raw => {
        const [pair, ...attributes] = raw.split(';');
        const index = pair.indexOf('=');
        const name = pair.slice(0, index).trim();
        const value = pair.slice(index + 1).trim();
        const expired = attributes.some(attribute => /^\s*Max-Age=0\s*$/i.test(attribute));
        if (expired || !value) jar.delete(name);
        else jar.set(name, value);
      });
      return response;
    },
    snapshot() {
      return new Map(jar);
    },
    restore(snapshot) {
      jar.clear();
      snapshot.forEach((value, name) => jar.set(name, value));
    }
  };
}

// Attend qu'une conséquence différée se produise, sans figer une durée.
async function waitFor(condition, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return condition();
}

/* ── Application ──────────────────────────────────────────────────────────── */

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function main() {
  const forgeUrl = await listen(forgeServer);

  process.env.GIT_PROVIDERS_JSON = JSON.stringify([
    {
      id: 'forge-oauth',
      name: 'Forge de test',
      type: 'gitlab',
      baseUrl: forgeUrl,
      oauth: { clientId: 'client-abc', clientSecret: 'secret-xyz', scopes: ['api'] },
      roots: ['group:1']
    },
    {
      id: 'forge-jeton',
      name: 'Forge sans OAuth',
      type: 'gitlab',
      baseUrl: forgeUrl,
      roots: ['group:1']
    }
  ]);

  const app = express();
  app.use(express.json());
  app.use('/api', require('./lib/routes/git-routes'));
  const appServer = http.createServer(app);
  const appUrl = await listen(appServer);

  const jar = makeJar();
  const call = (path, options = {}) => fetch(`${appUrl}${path}`, {
    redirect: 'manual',
    ...options,
    headers: { ...(options.headers || {}), Cookie: jar.header() }
  }).then(response => jar.accept(response));

  /* ── Ce que l'interface reçoit ──────────────────────────────────────────── */

  const providers = await (await call('/api/git/providers')).json();
  check('la forge OAuth s\'annonce comme telle, sans divulguer le client',
    providers.providers.map(provider => [provider.id, provider.oauth, provider.clientId]),
    [['forge-oauth', true, undefined], ['forge-jeton', false, undefined]]);

  /* ── Départ vers la forge ───────────────────────────────────────────────── */

  const start = await call('/api/auth/oauth/start?provider=forge-oauth&returnTo=%2Fedit%2Fform%2Fgit%2Fforge-oauth%2Fgroupe%2Fapp');
  const authorize = new URL(start.headers.get('location'));

  check('le départ redirige vers la page d\'autorisation de la forge',
    [start.status, authorize.origin, authorize.pathname],
    [302, forgeUrl, '/oauth/authorize']);

  check('la demande porte le client déclaré, la portée et la preuve PKCE',
    [
      authorize.searchParams.get('client_id'),
      authorize.searchParams.get('response_type'),
      authorize.searchParams.get('scope'),
      authorize.searchParams.get('code_challenge_method'),
      authorize.searchParams.get('redirect_uri'),
      authorize.searchParams.get('code_challenge').length > 20
    ],
    ['client-abc', 'code', 'api', 'S256', `${appUrl}/api/auth/oauth/callback`, true]);

  check('aucun secret client ne part dans le navigateur',
    start.headers.get('location').includes('secret-xyz'), false);

  const state = authorize.searchParams.get('state');
  const challenge = authorize.searchParams.get('code_challenge');

  /* ── Anti-rejeu ─────────────────────────────────────────────────────────── */

  const pendingCookies = jar.snapshot();

  const forged = await call('/api/auth/oauth/callback?code=code-valide&state=etat-invente');
  check('un état qui ne vient pas de nous est refusé, sans session ouverte',
    [forged.status, (await (await call('/api/auth/session')).json()).authenticated],
    [400, false]);

  /* ── Retour de la forge ─────────────────────────────────────────────────── */

  jar.restore(pendingCookies);
  const callback = await call(`/api/auth/oauth/callback?code=code-valide&state=${encodeURIComponent(state)}`);
  const page = await callback.text();

  check('le retour ouvre la session et ramène à la page de départ',
    [callback.status, page.includes('/edit/form/git/forge-oauth/groupe/app'), page.includes('tjurga')],
    [200, true, true]);

  check('la forge a bien vérifié la preuve PKCE et le secret client',
    [
      crypto.createHash('sha256').update(forge.lastExchange.code_verifier).digest('base64url') === challenge,
      forge.lastExchange.client_secret,
      forge.lastExchange.redirect_uri
    ],
    [true, 'secret-xyz', `${appUrl}/api/auth/oauth/callback`]);

  check('le cookie de demande est retiré une fois consommé',
    jar.snapshot().has('formatter_oauth'), false);

  const session = await (await call('/api/auth/session')).json();
  check('la session est celle de l\'utilisateur de la forge',
    [session.authenticated, session.provider, session.user.username],
    [true, 'forge-oauth', 'tjurga']);

  /* ── Renouvellement silencieux, plusieurs requêtes de front ─────────────── */

  // Le jeton rendu par la forge vit moins longtemps que la marge : la requête
  // suivante doit le renouveler.
  const beforeRefresh = forge.refreshCalls;
  const staleCookies = jar.snapshot();

  const concurrent = await Promise.all([
    call('/api/auth/session'),
    call('/api/auth/session'),
    call('/api/auth/session')
  ]);
  const payloads = await Promise.all(concurrent.map(response => response.json()));

  check('trois requêtes simultanées restent connectées…',
    payloads.map(payload => payload.authenticated), [true, true, true]);
  check('…et ne consomment qu\'un seul jeton de rafraîchissement',
    forge.refreshCalls - beforeRefresh, 1);

  // Une requête partie avant que le navigateur reçoive le cookie renouvelé
  // présente encore l'ancien : elle doit être servie, pas déconnectée.
  const refreshedCookies = jar.snapshot();
  jar.restore(staleCookies);
  const late = await (await call('/api/auth/session')).json();
  check('une requête arrivée avec le cookie précédent reste connectée',
    [late.authenticated, late.user.username], [true, 'tjurga']);

  jar.restore(refreshedCookies);

  /* ── Refus définitif de la forge ────────────────────────────────────────── */

  forge.denyRefresh = true;
  const denied = await call('/api/git/branches?provider=forge-oauth&project=1');
  const deniedPayload = await denied.json();

  check('une session que la forge ne renouvelle plus demande une reconnexion',
    [denied.status, deniedPayload.code], [401, 'AUTH_REQUIRED']);
  check('et son cookie est retiré', jar.snapshot().has('formatter_session'), false);

  /* ── Garde-fous ─────────────────────────────────────────────────────────── */

  // La forge refuse désormais de renouveler : les scénarios suivants repartent
  // d'une connexion neuve, avec un jeton qui n'expire pas pendant le test.
  forge.denyRefresh = false;
  forge.accessLifetime = 3600;

  const noOAuth = await call('/api/auth/oauth/start?provider=forge-jeton');
  check('une forge sans application OAuth déclarée le dit clairement',
    [noOAuth.status, (await noOAuth.text()).includes('Aucune application OAuth')], [400, true]);

  const unknown = await call('/api/auth/oauth/start?provider=inconnue');
  check('une forge inconnue est refusée', unknown.status, 404);

  jar.restore(new Map());
  const external = await call('/api/auth/oauth/start?provider=forge-oauth&returnTo=https%3A%2F%2Fexemple.test%2Fpiege');
  const afterExternal = await call(
    `/api/auth/oauth/callback?code=code-valide&state=${encodeURIComponent(new URL(external.headers.get('location')).searchParams.get('state'))}`
  );
  const externalPage = await afterExternal.text();
  check('une adresse de retour hors application est ramenée à l\'accueil',
    [externalPage.includes('exemple.test'), externalPage.includes('window.location.replace("/")')],
    [false, true]);

  /* ── Le jeton personnel reste une entrée valable ────────────────────────── */

  const withOAuthSession = jar.snapshot();
  jar.restore(new Map());

  await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ providerId: 'forge-jeton', mode: 'token', token: 'pat-valide' })
  });
  const byToken = await (await call('/api/auth/session')).json();
  check('la connexion par jeton personnel continue de fonctionner',
    [byToken.authenticated, byToken.provider, byToken.user.username],
    [true, 'forge-jeton', 'porteuse-de-jeton']);

  jar.restore(withOAuthSession);

  /* ── Déconnexion ────────────────────────────────────────────────────────── */

  const activeRefresh = forge.refresh;
  await call('/api/auth/logout', { method: 'POST' });

  // La révocation part après la réponse : la déconnexion ne doit pas attendre la
  // forge pour rendre la main.
  check('la déconnexion révoque le jeton chez la forge',
    await waitFor(() => forge.revoked.includes(activeRefresh)), true);
  check('et referme la session',
    (await (await call('/api/auth/session')).json()).authenticated, false);

  forgeServer.close();
  appServer.close();

  console.log(failures === 0 ? '\nTous les tests OAuth passent.' : `\n${failures} test(s) en échec.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
