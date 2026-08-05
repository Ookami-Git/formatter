const https = require('https');
const http = require('http');
const { HttpsProxyAgent } = require('https-proxy-agent');

const DEFAULT_TIMEOUT_MS = parseInt(process.env.HTTP_CLIENT_TIMEOUT_MS || '30000', 10);

// Build the right agent depending on proxy configuration and SSL verification policy.
function buildAgent(isHttps, ignoreSsl) {
  const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (proxy) {
    return new HttpsProxyAgent(proxy, {
      rejectUnauthorized: isHttps ? !ignoreSsl : undefined
    });
  }
  if (isHttps && ignoreSsl) {
    return new https.Agent({ rejectUnauthorized: false });
  }
  return undefined;
}

/**
 * Perform an HTTP(S) request with proxy and SSL-bypass support.
 * Never throws on non-2xx: the caller inspects `status`.
 * @returns {Promise<{status:number, headers:object, body:string}>}
 */
function request(urlStr, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    ignoreSsl = false,
    timeout = DEFAULT_TIMEOUT_MS
  } = options;

  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlStr);
    } catch (e) {
      return reject(new Error(`URL invalide : ${urlStr}`));
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const httpModule = isHttps ? https : http;

    const requestHeaders = {
      'User-Agent': 'ConfigFormGenerator/1.0',
      'Accept': 'application/json, text/plain, text/yaml, */*',
      ...headers
    };

    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!requestHeaders['Content-Type'] && typeof body !== 'string') {
        requestHeaders['Content-Type'] = 'application/json';
      }
      requestHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = httpModule.request(urlStr, {
      method,
      headers: requestHeaders,
      agent: buildAgent(isHttps, ignoreSsl)
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        resolve({ status: res.statusCode, headers: res.headers, body: data });
      });
    });

    req.setTimeout(timeout, () => {
      req.destroy(new Error(`Délai d'attente dépassé (${timeout} ms) pour ${parsedUrl.origin}`));
    });

    req.on('error', reject);

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

/**
 * Same as request() but parses the response as JSON and raises a descriptive
 * error on non-2xx statuses, extracting the provider error message when present.
 */
async function requestJson(urlStr, options = {}) {
  const res = await request(urlStr, options);

  let parsed = null;
  if (res.body) {
    try {
      parsed = JSON.parse(res.body);
    } catch (e) {
      parsed = null;
    }
  }

  if (res.status < 200 || res.status >= 300) {
    const providerMessage = parsed && (parsed.message || parsed.error_description || parsed.error);
    const detail = providerMessage
      ? (typeof providerMessage === 'string' ? providerMessage : JSON.stringify(providerMessage))
      : (res.body || '').slice(0, 200);
    const err = new Error(`HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
    err.status = res.status;
    err.body = parsed;
    throw err;
  }

  if (parsed === null && res.body) {
    const err = new Error('Réponse non conforme : JSON attendu.');
    err.status = res.status;
    throw err;
  }

  return { data: parsed, headers: res.headers, status: res.status };
}

module.exports = { request, requestJson };
