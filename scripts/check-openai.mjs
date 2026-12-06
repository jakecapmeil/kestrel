import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import worker from '../src/index.js';

const raw = new DatabaseSync(':memory:');
for (const migration of readdirSync(new URL('../migrations/', import.meta.url)).filter((name) => name.endsWith('.sql')).sort()) {
  raw.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
}
const db = {
  async batch(statements) { return Promise.all(statements.map((statement) => statement.run())); },
  prepare(sql) {
    const statement = raw.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return statement.get(...args) ?? null; },
      async all() { return { results: statement.all(...args) }; },
      async run() { return statement.run(...args); },
    };
  },
};
const origin = 'https://kestrelrunning.com';
const resource = origin + '/mcp/openai';
const legacyToken = 'f'.repeat(48);
const env = { DB: db, SUPABASE_URL: 'https://auth.test', SUPABASE_KEY: 'stub' };
raw.prepare('INSERT INTO people (id, name, color, email, created_at, age_ok, coach_token) VALUES (?, ?, ?, ?, 0, ?, ?)')
  .run('runner', 'Test Runner', '#000000', 'runner@example.org', 1, legacyToken);
raw.prepare('INSERT INTO people (id, name, color, email, created_at, age_ok) VALUES (?, ?, ?, ?, 0, ?)')
  .run('unfinished', 'Unfinished Runner', '#000000', 'unfinished@example.org', 0);
globalThis.fetch = async (url, { headers } = {}) => {
  assert.equal(url, env.SUPABASE_URL + '/auth/v1/user');
  const id = headers.Authorization.split(' ')[1];
  return ['runner', 'unfinished'].includes(id)
    ? Response.json({ id, email: id + '@example.org', email_confirmed_at: '2026-12-05' })
    : Response.json({}, { status: 401 });
};

const send = (path, options) => worker.fetch(new Request(new URL(path, origin), options), env);
const jsonPost = (path, data, bearer) => send(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
  body: JSON.stringify(data),
});
const rpc = (method, params = {}, bearer, path = resource) => jsonPost(path, { jsonrpc: '2.0', id: 1, method, params }, bearer);
const result = async (response) => {
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.result, JSON.stringify(data));
  return data.result;
};

const probe = await send(resource);
assert.equal(probe.status, 401);
const metadataUrl = probe.headers.get('WWW-Authenticate').match(/resource_metadata="([^"]+)"/)[1];
const discovery = await (await send(metadataUrl)).json();
assert.equal(discovery.resource, resource);
const issuer = discovery.authorization_servers[0];
const metadata = await (await send('/.well-known/oauth-authorization-server' + new URL(issuer).pathname)).json();
assert.equal(metadata.issuer, issuer);
assert.equal(metadata.authorization_response_iss_parameter_supported, true);
assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);

const initialized = await result(await rpc('initialize', { protocolVersion: '2025-11-25' }));
assert.equal(initialized.protocolVersion, '2025-11-25');
const { tools } = await result(await rpc('tools/list'));
const { tools: claude } = await result(await rpc('tools/list', {}, undefined, '/mcp/coach/' + legacyToken));
assert.deepEqual(tools.map(({ name }) => name), claude.map(({ name }) => name).filter((name) => name !== 'connect_watch'));
assert.ok(tools.every((tool) => tool._meta.securitySchemes[0].scopes.includes('kestrel:coach')));
assert.deepEqual(claude.find(({ name }) => name === 'watch_status').annotations,
  { title: 'watch status', readOnlyHint: true, openWorldHint: false });
assert.equal((await send('/.well-known/oauth-authorization-server')).status, 404);
const unsigned = await result(await rpc('tools/call', { name: 'get_coach_context' }));
assert.equal(unsigned.isError, true);
assert.match(unsigned._meta['mcp/www_authenticate'][0], /invalid_token/);
assert.equal((await rpc('tools/call', { name: 'get_coach_context' }, legacyToken)).status, 401);

const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
assert.equal((await jsonPost(metadata.registration_endpoint, { redirect_uris: [callback + '.invalid'] })).status, 400);
const register = await jsonPost(metadata.registration_endpoint, { redirect_uris: [callback], token_endpoint_auth_method: 'none' });
assert.equal(register.status, 201);
const { client_id } = await register.json();
const verifier = 'a'.repeat(43);
const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
const challenge = Buffer.from(digest).toString('base64url');

const authParams = {
  response_type: 'code', client_id, redirect_uri: callback, resource, scope: 'kestrel:coach',
  state: 'client state', code_challenge: challenge, code_challenge_method: 'S256',
};
const authorize = (changes = {}) => send(metadata.authorization_endpoint + '?' + new URLSearchParams({ ...authParams, ...changes }));
assert.equal((await authorize({ redirect_uri: 'https://chatgpt.com/connector/oauth/unregistered' })).status, 400);
const invalidTarget = new URL((await authorize({ resource: origin + '/api/' })).headers.get('Location'));
assert.equal(invalidTarget.searchParams.get('error'), 'invalid_target');
assert.equal(invalidTarget.searchParams.get('iss'), issuer);

async function pending() {
  const response = await authorize();
  assert.equal(response.status, 303);
  const url = new URL(response.headers.get('Location'));
  assert.equal(url.pathname, '/');
  return new URLSearchParams(url.hash.slice(1)).get('kestrel-connect');
}
const consent = (id, decision, who) => jsonPost('/api/coach/openai/consent', { id, decision }, who);

const denied = await pending();
assert.equal((await consent(denied, 'allow')).status, 401);
assert.equal((await consent(denied, 'allow', 'unfinished')).status, 403);
const denyResponse = await consent(denied, 'deny', 'runner');
const deniedCallback = new URL((await denyResponse.json()).redirect);
assert.equal(deniedCallback.searchParams.get('error'), 'access_denied');
assert.equal(deniedCallback.searchParams.get('state'), authParams.state);
assert.equal(deniedCallback.searchParams.get('iss'), issuer);
assert.equal((await consent(denied, 'allow', 'runner')).status, 400);

const allowed = await pending();
const approved = await consent(allowed, 'allow', 'runner');
assert.equal(approved.status, 200);
const approvedCallback = new URL((await approved.json()).redirect);
assert.equal(approvedCallback.searchParams.get('state'), authParams.state);
assert.equal(approvedCallback.searchParams.get('iss'), issuer);
const code = approvedCallback.searchParams.get('code');
assert.ok(code);
assert.equal((await consent(allowed, 'allow', 'runner')).status, 400);

function token(params, endpoint = metadata.token_endpoint) {
  return send(endpoint, { method: 'POST', body: new URLSearchParams({ client_id, resource, ...params }) });
}
const exchange = { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback };
assert.equal((await (await token({ ...exchange, code_verifier: 'b'.repeat(43) })).json()).error, 'invalid_grant');
assert.equal((await (await token({ ...exchange, redirect_uri: 'https://chatgpt.com/connector/oauth/another' })).json()).error, 'invalid_grant');
assert.equal((await (await token({ ...exchange, resource: origin })).json()).error, 'invalid_target');
const exchanged = await Promise.all([token(exchange), token(exchange)]);
assert.deepEqual(exchanged.map(({ status }) => status).sort(), [200, 400]);
const session = await exchanged.find(({ ok }) => ok).json();
assert.ok(session.access_token && session.refresh_token);
assert.equal(session.scope, 'kestrel:coach');
assert.equal((await rpc('tools/list', {}, session.access_token, 'https://other.test/mcp/openai')).status, 401);
assert.equal((await send('/api/me', { headers: { Authorization: 'Bearer ' + session.access_token } })).status, 401);
const context = await result(await rpc('tools/call', { name: 'get_coach_context' }, session.access_token));
assert.ok(!context.isError, JSON.stringify(context));
const legacy = await result(await rpc('tools/call', { name: 'get_coach_context' }, undefined, '/mcp/coach/' + legacyToken));
assert.ok(!legacy.isError, JSON.stringify(legacy));
assert.deepEqual(JSON.parse(context.content[0].text), JSON.parse(legacy.content[0].text));
const callStatus = { name: 'set_training_status', arguments: { status: 'resting' } };
assert.equal((await result(await rpc('tools/call', callStatus))).isError, true);
assert.equal(raw.prepare("SELECT training_status FROM people WHERE id = 'runner'").get().training_status, 'running');
assert.ok(!(await result(await rpc('tools/call', callStatus, session.access_token))).isError);
assert.equal(raw.prepare("SELECT training_status FROM people WHERE id = 'runner'").get().training_status, 'resting');

const refresh = { grant_type: 'refresh_token', refresh_token: session.refresh_token };
assert.equal((await (await token({ ...refresh, client_id: 'd'.repeat(43) })).json()).error, 'invalid_grant');
const rotated = await Promise.all([token(refresh), token(refresh)]);
assert.deepEqual(rotated.map(({ status }) => status).sort(), [200, 400]);
const fresh = await rotated.find(({ ok }) => ok).json();
assert.equal((await rpc('tools/list', {}, session.access_token)).status, 401);
assert.equal((await rpc('tools/list', {}, fresh.access_token)).status, 200);
const signedIn = { headers: { Authorization: 'Bearer runner' } };
assert.deepEqual(await (await send('/api/coach/openai', signedIn)).json(), { connected: true });
assert.deepEqual(await (await send('/api/coach/openai', { ...signedIn, method: 'DELETE' })).json(), { connected: false });
assert.equal((await rpc('tools/list', {}, fresh.access_token)).status, 401);
assert.equal((await token({ ...refresh, refresh_token: fresh.refresh_token })).status, 400);
assert.equal((await rpc('tools/list', {}, undefined, '/mcp/coach/' + legacyToken)).status, 200);
console.log(`OpenAI connector checks passed (${tools.length} tools, OAuth, account isolation, Claude compatibility)`);
