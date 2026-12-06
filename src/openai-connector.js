// OAuth for the shared MCP address. Supabase still verifies the Kestrel user's browser session.
export const OPENAI_MCP = '/mcp/openai';
export const OPENAI_SCOPE = 'kestrel:coach';
const OAUTH = '/mcp/oauth';
const RESOURCE_METADATA = '/.well-known/oauth-protected-resource' + OPENAI_MCP;
const ISSUER_METADATA = '/.well-known/oauth-authorization-server' + OAUTH;
const ACCESS_SECONDS = 3600;
const REFRESH_MS = 30 * 86400_000;
const CONSENT_MS = 15 * 60_000;
const CODE_MS = 2 * 60_000;
const MAX_BODY = 16 * 1024;
const PRIVATE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const CLIENT_METHODS = ['authorization_code', 'refresh_token'];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

const json = (body, status = 200) => Response.json(body, { status, headers: PRIVATE });
const oauthError = (error, error_description, status = 400) => json({ error, error_description }, status);
const redirect = (url) => new Response(null, { status: 303, headers: { ...PRIVATE, Location: url } });
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const digest = async (value) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const resourceFor = (url) => url.origin + OPENAI_MCP;
const issuerFor = (url) => url.origin + OAUTH;

function callbackUrl(value) {
  if (typeof value !== 'string' || value.length > 300) return null;
  const url = URL.parse(value);
  if (!url || url.href !== value || url.username || url.password || url.search || url.hash) return null;
  if (url.origin === 'https://chatgpt.com' &&
      (url.pathname === '/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(url.pathname))) return url;
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && /^\/callback(?:\/[A-Za-z0-9_-]+)?$/.test(url.pathname)) return url;
  return null;
}

function matchesCallback(value, registered) {
  const url = callbackUrl(value);
  if (!url) return false;
  if (registered.includes(value)) return true;
  if (url.protocol !== 'http:') return false;
  url.port = '';
  return registered.includes(url.href);
}

export async function readBoundedBody(request, limit) {
  if (!request.body || Number(request.headers.get('Content-Length')) > limit) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
  } catch { return null; }
  finally { reader.releaseLock(); }
}

function readBody(request, type) {
  return request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === type
    ? readBoundedBody(request, MAX_BODY) : null;
}

async function register(request, db) {
  const body = await readBody(request, 'application/json');
  let client;
  try { client = JSON.parse(body); } catch { /* report invalid metadata below */ }
  if (!client || (client.token_endpoint_auth_method ?? 'none') !== 'none' ||
      (client.response_types !== undefined && (!Array.isArray(client.response_types) ||
        client.response_types.length !== 1 || client.response_types[0] !== 'code')) ||
      (client.grant_types !== undefined && (!Array.isArray(client.grant_types) ||
        !client.grant_types.includes('authorization_code') || client.grant_types.some((type) => !CLIENT_METHODS.includes(type))))) {
    return oauthError('invalid_client_metadata', 'Kestrel supports public OAuth clients using authorization code with PKCE and refresh tokens.');
  }
  if (!Array.isArray(client.redirect_uris) || !client.redirect_uris.length ||
      client.redirect_uris.length > 4 || client.redirect_uris.some((uri) => !callbackUrl(uri))) {
    return oauthError('invalid_redirect_uri', 'Use an OpenAI callback or a Codex loopback callback.');
  }

  // These are public clients. Reuse a registration for the same allowlisted callback set.
  const redirects = JSON.stringify([...new Set(client.redirect_uris)].sort());
  await db.prepare('INSERT OR IGNORE INTO openai_clients (id, redirects) VALUES (?, ?)').bind(secret(), redirects).run();
  const row = await db.prepare('SELECT id FROM openai_clients WHERE redirects = ?').bind(redirects).first();
  return json({
    client_id: row.id, redirect_uris: client.redirect_uris, response_types: ['code'],
    grant_types: CLIENT_METHODS, token_endpoint_auth_method: 'none', scope: OPENAI_SCOPE,
  }, 201);
}

function callback(grant, result) {
  const url = new URL(grant.redirect_uri);
  for (const [key, value] of Object.entries(result)) url.searchParams.set(key, value);
  if (grant.state !== null) url.searchParams.set('state', grant.state);
  url.searchParams.set('iss', new URL(grant.resource).origin + OAUTH);
  return url.href;
}

async function authorize(db, url) {
  const q = url.searchParams;
  const clientId = q.get('client_id');
  const uri = q.get('redirect_uri');
  const state = q.get('state');
  if (!tokenPattern.test(clientId ?? '') || (state?.length ?? 0) > 2048 ||
      [...new Set(q.keys())].some((key) => q.getAll(key).length > 1)) return oauthError('invalid_request', 'Invalid authorization request.');
  const client = await db.prepare('SELECT redirects FROM openai_clients WHERE id = ?').bind(clientId).first();
  if (!client || !matchesCallback(uri, JSON.parse(client.redirects))) return oauthError('invalid_request', 'The callback is not registered for this client.');

  const resource = resourceFor(url);
  const grant = { redirect_uri: uri, state, resource };
  const fail = (error) => redirect(callback(grant, { error }));
  if (q.get('response_type') !== 'code') return fail('unsupported_response_type');
  if (q.has('resource') && q.get('resource') !== resource) return fail('invalid_target');
  if (q.has('scope') && q.get('scope') !== OPENAI_SCOPE) return fail('invalid_scope');
  const challenge = q.get('code_challenge');
  if (!tokenPattern.test(challenge ?? '') || q.get('code_challenge_method') !== 'S256') return fail('invalid_request');

  const id = secret();
  await db.prepare(`INSERT INTO openai_grants (id, client_id, resource, redirect_uri, state, challenge, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(await digest(id), clientId, resource, uri, state, challenge, Date.now() + CONSENT_MS).run();
  return redirect(url.origin + '/#kestrel-connect=' + id);
}

export async function openaiConsent(db, url, personId, { id, decision }) {
  if (typeof id !== 'string' || !tokenPattern.test(id) || !['allow', 'deny'].includes(decision)) {
    return json({ error: 'Start the connection again from your plugin.' }, 400);
  }
  const now = Date.now();
  const resource = resourceFor(url);
  const idHash = await digest(id);
  const code = decision === 'allow' ? secret() : null;
  const row = code
    ? await db.prepare(`UPDATE openai_grants SET person_id = ?, code_hash = ?, expires_at = ?
        WHERE id = ? AND resource = ? AND person_id IS NULL AND expires_at > ?
        RETURNING resource, redirect_uri, state`).bind(personId, await digest(code), now + CODE_MS, idHash, resource, now).first()
    : await db.prepare(`DELETE FROM openai_grants WHERE id = ? AND resource = ? AND person_id IS NULL AND expires_at > ?
        RETURNING resource, redirect_uri, state`).bind(idHash, resource, now).first();
  if (!row) return json({ error: 'This connection request has expired. Start again from your plugin.' }, 400);
  return json({ redirect: callback(row, code ? { code } : { error: 'access_denied' }) });
}

async function exchange(request, db, url) {
  const body = await readBody(request, 'application/x-www-form-urlencoded');
  if (!body) return oauthError('invalid_request', 'Expected form-encoded token parameters.');
  const q = new URLSearchParams(body);
  if (request.headers.has('Authorization') || q.has('client_secret') ||
      [...new Set(q.keys())].some((key) => q.getAll(key).length > 1)) return oauthError('invalid_request', 'Invalid token parameters.');
  const clientId = q.get('client_id');
  if (!tokenPattern.test(clientId ?? '')) return oauthError('invalid_client', 'A registered public client ID is required.');
  const type = q.get('grant_type');
  if (!CLIENT_METHODS.includes(type)) return oauthError('unsupported_grant_type', 'Use an authorization code or refresh token.');
  const resource = resourceFor(url);
  if (q.has('resource') && q.get('resource') !== resource) return oauthError('invalid_target', 'The resource must be the Kestrel MCP server.');
  if (q.has('scope') && q.get('scope') !== OPENAI_SCOPE) return oauthError('invalid_scope', 'Unknown Kestrel scope.');

  const credential = q.get(type === 'authorization_code' ? 'code' : 'refresh_token');
  const invalidGrant = () => oauthError('invalid_grant', 'The code or refresh token is invalid or has expired. Reconnect Kestrel.');
  if (!tokenPattern.test(credential ?? '')) return invalidGrant();
  const access = secret();
  const refresh = secret();
  const now = Date.now();
  const [accessHash, refreshHash, credentialHash] = await Promise.all([digest(access), digest(refresh), digest(credential)]);
  const update = `UPDATE openai_grants SET access_hash = ?, refresh_hash = ?, access_expires_at = ?, expires_at = ?,
      code_hash = NULL, state = NULL, challenge = NULL
    WHERE client_id = ? AND resource = ? AND expires_at > ? AND person_id IN (SELECT id FROM people WHERE age_ok = 1) AND `;
  const args = [accessHash, refreshHash, now + ACCESS_SECONDS * 1000, now + REFRESH_MS, clientId, resource, now, credentialHash];
  let row;
  // Updating the same grant consumes a code or refresh token atomically, including concurrent requests.
  if (type === 'authorization_code') {
    const verifier = q.get('code_verifier');
    const uri = q.get('redirect_uri');
    if (!verifierPattern.test(verifier ?? '') || !callbackUrl(uri)) return invalidGrant();
    row = await db.prepare(update + 'code_hash = ? AND challenge = ? AND redirect_uri = ? RETURNING id')
      .bind(...args, await digest(verifier), uri).first();
  } else {
    row = await db.prepare(update + 'refresh_hash = ? RETURNING id').bind(...args).first();
  }
  if (!row) return invalidGrant();
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: OPENAI_SCOPE });
}

export async function openaiPerson(db, url, authorization) {
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  if (!match) return null;
  const row = await db.prepare(`SELECT g.person_id FROM openai_grants g JOIN people p ON p.id = g.person_id
    WHERE g.access_hash = ? AND g.resource = ? AND g.access_expires_at > ? AND p.age_ok = 1`)
    .bind(await digest(match[1]), resourceFor(url), Date.now()).first();
  return row?.person_id ?? null;
}

export function openaiChallenge(url, invalid = false) {
  const challenge = `Bearer resource_metadata="${url.origin + RESOURCE_METADATA}", scope="${OPENAI_SCOPE}"`;
  return invalid ? challenge + ', error="invalid_token", error_description="Connect your Kestrel account to continue."' : challenge;
}

export function openaiConnections(db, personId) {
  return db.prepare('SELECT 1 FROM openai_grants WHERE person_id = ? AND refresh_hash IS NOT NULL AND expires_at > ? LIMIT 1')
    .bind(personId, Date.now()).first();
}

export function disconnectOpenai(db, personId) {
  return db.prepare('DELETE FROM openai_grants WHERE person_id = ?').bind(personId).run();
}

export function expireOpenai(db) {
  return db.prepare('DELETE FROM openai_grants WHERE expires_at <= ?').bind(Date.now()).run();
}

export function openaiOAuth(request, env, url) {
  const { method } = request;
  const { pathname } = url;
  if (method === 'GET' && pathname === RESOURCE_METADATA) {
    return json({ resource: resourceFor(url), authorization_servers: [issuerFor(url)], scopes_supported: [OPENAI_SCOPE], bearer_methods_supported: ['header'] });
  }
  if (method === 'GET' && pathname === ISSUER_METADATA) {
    const issuer = issuerFor(url);
    return json({
      issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
      registration_endpoint: issuer + '/register', authorization_response_iss_parameter_supported: true,
      response_types_supported: ['code'], grant_types_supported: CLIENT_METHODS, code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], scopes_supported: [OPENAI_SCOPE],
    });
  }
  if (method === 'GET' && pathname === OAUTH + '/authorize') return authorize(env.DB, url);
  if (method === 'POST' && pathname === OAUTH + '/register') return register(request, env.DB);
  if (method === 'POST' && pathname === OAUTH + '/token') return exchange(request, env.DB, url);
  return null;
}
