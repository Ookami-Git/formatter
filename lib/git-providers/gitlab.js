const { requestJson } = require('../http-client');

/**
 * GitLab provider (API v4).
 *
 * Every call is made on behalf of the connected user, using the credentials
 * held in their encrypted session. The server never owns a token of its own.
 *
 * A provider context looks like:
 *   { baseUrl, ignoreSsl, api: { type: 'private' | 'bearer', token } }
 */

const MAX_PAGES = 20;
const PER_PAGE = 100;

function apiRoot(ctx) {
  return `${String(ctx.baseUrl).replace(/\/+$/, '')}/api/v4`;
}

function authHeaders(ctx) {
  if (!ctx.api || !ctx.api.token) return {};
  return ctx.api.type === 'bearer'
    ? { 'Authorization': `Bearer ${ctx.api.token}` }
    : { 'PRIVATE-TOKEN': ctx.api.token };
}

// GitLab accepts either the numeric id or the URL-encoded full path.
function encodeId(id) {
  const value = String(id).trim();
  return /^\d+$/.test(value) ? value : encodeURIComponent(value);
}

function buildQuery(params) {
  const search = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      search.append(key, String(value));
    }
  });
  const query = search.toString();
  return query ? `?${query}` : '';
}

async function callApi(ctx, endpoint, params, options = {}) {
  const url = `${apiRoot(ctx)}${endpoint}${buildQuery(params)}`;
  const { data, headers } = await requestJson(url, {
    method: options.method || 'GET',
    headers: { ...authHeaders(ctx), ...(options.headers || {}) },
    body: options.body,
    ignoreSsl: !!ctx.ignoreSsl
  });
  return { data, headers };
}

// Follow GitLab's `x-next-page` header, bounded to avoid unbounded crawls.
async function paginate(ctx, endpoint, params) {
  const results = [];
  let page = 1;

  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, headers } = await callApi(ctx, endpoint, { ...params, per_page: PER_PAGE, page });
    if (!Array.isArray(data) || data.length === 0) break;
    results.push(...data);

    const nextPage = headers['x-next-page'];
    if (!nextPage) break;
    page = parseInt(nextPage, 10);
    if (!page) break;
  }

  return results;
}

/**
 * Exchange a username/password for an OAuth token (resource owner grant).
 * Many GitLab instances disable this grant or enforce 2FA; the caller falls
 * back to a personal access token in that case.
 */
async function loginWithPassword(ctx, username, password) {
  const url = `${String(ctx.baseUrl).replace(/\/+$/, '')}/oauth/token`;
  const { data } = await requestJson(url, {
    method: 'POST',
    body: { grant_type: 'password', username, password },
    ignoreSsl: !!ctx.ignoreSsl
  });
  if (!data || !data.access_token) {
    throw new Error("Réponse OAuth inattendue : aucun access_token retourné.");
  }
  return data.access_token;
}

/* ------------------------------------------------------------------ *
 * OAuth (authorization code + PKCE)
 *
 * The endpoints and the token payload are GitLab's; the flow itself lives in
 * lib/oauth.js. Another forge only has to expose the same three calls.
 * ------------------------------------------------------------------ */

function oauthEndpoint(ctx, path) {
  return `${String(ctx.baseUrl).replace(/\/+$/, '')}${path}`;
}

// The `api` scope covers both the REST calls and pushing over HTTPS.
const OAUTH_DEFAULT_SCOPES = ['api'];

function oauthAuthorizeUrl(ctx, { clientId, redirectUri, state, codeChallenge, scopes }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    state,
    scope: (scopes && scopes.length ? scopes : OAUTH_DEFAULT_SCOPES).join(' '),
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  });
  return `${oauthEndpoint(ctx, '/oauth/authorize')}?${params.toString()}`;
}

// GitLab expects the token endpoint to be posted as a form, not as JSON.
async function postForm(ctx, path, fields) {
  const body = new URLSearchParams();
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') body.append(key, String(value));
  });

  const { data } = await requestJson(oauthEndpoint(ctx, path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    ignoreSsl: !!ctx.ignoreSsl
  });
  return data;
}

function readTokenResponse(data) {
  if (!data || !data.access_token) {
    throw new Error("Réponse OAuth inattendue : aucun access_token retourné.");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    // GitLab returns 7200 s; assume a short life rather than none when absent.
    expiresIn: parseInt(data.expires_in, 10) || 3600
  };
}

async function oauthExchangeCode(ctx, { clientId, clientSecret, redirectUri, code, codeVerifier }) {
  return readTokenResponse(await postForm(ctx, '/oauth/token', {
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    code,
    code_verifier: codeVerifier
  }));
}

async function oauthRefresh(ctx, { clientId, clientSecret, refreshToken, redirectUri }) {
  return readTokenResponse(await postForm(ctx, '/oauth/token', {
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    redirect_uri: redirectUri
  }));
}

// Best-effort: a session closed by the user should not leave a live token behind.
async function oauthRevoke(ctx, { clientId, clientSecret, token }) {
  await postForm(ctx, '/oauth/revoke', {
    client_id: clientId,
    client_secret: clientSecret,
    token
  });
}

async function getCurrentUser(ctx) {
  const { data } = await callApi(ctx, '/user');
  return {
    id: data.id,
    username: data.username,
    name: data.name || data.username,
    email: data.email || data.public_email || null,
    avatarUrl: data.avatar_url || null,
    webUrl: data.web_url || null
  };
}

function mapGroup(group) {
  return {
    kind: 'group',
    id: String(group.id),
    path: group.full_path,
    name: group.name,
    label: group.full_name || group.name,
    description: group.description || '',
    webUrl: group.web_url || null
  };
}

function mapProject(project) {
  return {
    kind: 'project',
    id: String(project.id),
    path: project.path_with_namespace,
    name: project.name,
    label: project.name_with_namespace || project.name,
    description: project.description || '',
    webUrl: project.web_url || null,
    repoUrl: project.http_url_to_repo || null,
    defaultBranch: project.default_branch || null,
    archived: !!project.archived
  };
}

async function getGroup(ctx, groupId) {
  const { data } = await callApi(ctx, `/groups/${encodeId(groupId)}`, { with_projects: false });
  return mapGroup(data);
}

async function getProject(ctx, projectId) {
  const { data } = await callApi(ctx, `/projects/${encodeId(projectId)}`);
  return mapProject(data);
}

/**
 * Direct children of a group: subgroups first, then projects.
 * Recursion is driven by the client expanding one level at a time, which keeps
 * the first render fast on large hierarchies.
 */
async function getGroupChildren(ctx, groupId) {
  const [subgroups, projects] = await Promise.all([
    paginate(ctx, `/groups/${encodeId(groupId)}/subgroups`, { order_by: 'name', sort: 'asc' }),
    paginate(ctx, `/groups/${encodeId(groupId)}/projects`, {
      order_by: 'name',
      sort: 'asc',
      archived: false,
      with_shared: false
    })
  ]);

  return [
    ...subgroups.map(mapGroup),
    ...projects.map(mapProject)
  ];
}

// Search projects below a group, including every nested subgroup.
async function searchProjects(ctx, groupId, query) {
  const projects = await paginate(ctx, `/groups/${encodeId(groupId)}/projects`, {
    search: query,
    include_subgroups: true,
    order_by: 'name',
    sort: 'asc',
    archived: false
  });
  return projects.map(mapProject);
}

async function getBranches(ctx, projectId) {
  const branches = await paginate(ctx, `/projects/${encodeId(projectId)}/repository/branches`, {});
  return branches.map(branch => ({
    name: branch.name,
    isDefault: !!branch.default,
    protected: !!branch.protected
  }));
}

/**
 * Read a single file without cloning. Returns null when the file (or the ref)
 * does not exist, which is how "this project is not set up yet" is detected.
 */
async function getFileContent(ctx, projectId, filePath, ref) {
  const endpoint = `/projects/${encodeId(projectId)}/repository/files/${encodeURIComponent(filePath)}/raw`;
  const url = `${apiRoot(ctx)}${endpoint}${buildQuery({ ref })}`;

  const { request } = require('../http-client');
  const res = await request(url, {
    headers: authHeaders(ctx),
    ignoreSsl: !!ctx.ignoreSsl
  });

  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(`Lecture de ${filePath} impossible (HTTP ${res.status}).`);
    err.status = res.status;
    throw err;
  }
  return res.body;
}

// Web URL used to open a merge request from the work branch back to the source.
function buildMergeRequestUrl(project, sourceBranch, workBranch) {
  if (!project || !project.webUrl) return null;
  const params = new URLSearchParams({
    'merge_request[source_branch]': workBranch,
    'merge_request[target_branch]': sourceBranch
  });
  return `${project.webUrl}/-/merge_requests/new?${params.toString()}`;
}

module.exports = {
  type: 'gitlab',
  oauth: {
    defaultScopes: OAUTH_DEFAULT_SCOPES,
    authorizeUrl: oauthAuthorizeUrl,
    exchangeCode: oauthExchangeCode,
    refresh: oauthRefresh,
    revoke: oauthRevoke
  },
  loginWithPassword,
  getCurrentUser,
  getGroup,
  getProject,
  getGroupChildren,
  searchProjects,
  getBranches,
  getFileContent,
  buildMergeRequestUrl
};
