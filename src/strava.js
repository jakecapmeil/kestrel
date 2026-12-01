// Strava, one way: Kestrel writes to the runner's own Strava runs. It never reads other people's Strava data.
//   - Shoes: the pair Kestrel has the run in (see the shoe tracker) is set as the run's gear on Strava, so Strava's shoe
//     mileage matches. Strava keeps gear mileage itself; it does not let an app edit a run's distance.
//   - Description (opt-in): the run's note from Kestrel, and the day's splits, added under a "Kestrel" line.
// Runs still arrive from the watch through intervals.icu; this only decorates the same run on Strava, found by its start time.
// Needs a Strava API app (STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET as Worker secrets). Without them nothing here runs.
// A runner's tokens are encrypted at rest (the same key as the intervals.icu key) and never sent to a browser.
import { encrypt, decrypt } from './train/intervals.js';

export class StravaError extends Error {}

const API = 'https://www.strava.com/api/v3';
const AUTH = 'https://www.strava.com/oauth';
const SCOPE = 'read,activity:read_all,activity:write,profile:read_all';
const PUSH_DAYS = 7; // only recent runs are touched
const PUSH_PER_SYNC = 6; // Workers cap the requests in one run; the rest go next hour
const MARK = '— Kestrel —';
const DEFAULTS = { shoes: true, description: false };

export const stravaConfigured = (env) => !!(env.STRAVA_CLIENT_ID && env.STRAVA_CLIENT_SECRET);
const redirectUri = (url) => `${url.origin}/api/strava/callback`;

// Shoe mapping needs the runner's shoe list; index.js owns it and sets this at start-up:
// (db, personRow, workoutIds) -> Map(workout id -> shoe id). Null until then.
let shoeResolver = null;
export const setShoeResolver = (fn) => { shoeResolver = fn; };

// ------------------------------------------------------------------ OAuth

// The state is the runner's id, encrypted and time-limited: the callback is a plain browser redirect with no sign-in.
async function stateFor(env, personId) { return encrypt(env, JSON.stringify({ p: personId, exp: Date.now() + 15 * 60000 })); }

export async function authorizeUrl(env, url, personId) {
  if (!stravaConfigured(env)) throw new StravaError('Strava is not set up on this server yet.');
  const q = new URLSearchParams({
    client_id: env.STRAVA_CLIENT_ID, redirect_uri: redirectUri(url), response_type: 'code', approval_prompt: 'auto', scope: SCOPE,
    state: await stateFor(env, personId),
  });
  return `${AUTH}/authorize?${q}`;
}

async function tokenRequest(env, params) {
  const res = await fetch(`${AUTH}/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, ...params }),
  });
  if (!res.ok) throw new StravaError(res.status === 400 || res.status === 401 ? 'Strava refused the sign-in. Connect again.' : `Strava error ${res.status}`);
  return res.json();
}

// The redirect back from Strava: stores the tokens and sends the runner to the app.
export async function handleCallback(env, url) {
  const back = (q) => new Response(null, { status: 302, headers: { Location: `/?strava=${q}` } });
  if (url.searchParams.get('error')) return back('denied');
  try {
    const st = JSON.parse(await decrypt(env, url.searchParams.get('state')));
    if (!st?.p || st.exp < Date.now()) return back('expired');
    const granted = String(url.searchParams.get('scope') || '');
    if (!granted.includes('activity:write')) return back('scope'); // the runner unticked "update your activities"
    const t = await tokenRequest(env, { grant_type: 'authorization_code', code: url.searchParams.get('code') || '' });
    await env.DB.prepare(
      `INSERT INTO strava_links (person_id, athlete_id, access_enc, refresh_enc, expires_at, options, gear_map, connected_at, status)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, 'ok')
       ON CONFLICT(person_id) DO UPDATE SET athlete_id = excluded.athlete_id, access_enc = excluded.access_enc, refresh_enc = excluded.refresh_enc,
         expires_at = excluded.expires_at, connected_at = excluded.connected_at, status = 'ok'`
    ).bind(st.p, String(t.athlete?.id || ''), await encrypt(env, t.access_token), await encrypt(env, t.refresh_token), t.expires_at * 1000, JSON.stringify(DEFAULTS), Date.now()).run();
    return back('connected');
  } catch (err) {
    console.error('strava callback', String(err));
    return back('error');
  }
}

async function linkOf(db, personId) {
  return db.prepare('SELECT * FROM strava_links WHERE person_id = ?').bind(personId).first();
}

// A working access token, refreshed when it is within a minute of expiring.
async function accessToken(env, link) {
  if (link.expires_at > Date.now() + 60000) return decrypt(env, link.access_enc);
  const t = await tokenRequest(env, { grant_type: 'refresh_token', refresh_token: await decrypt(env, link.refresh_enc) });
  await env.DB.prepare('UPDATE strava_links SET access_enc = ?, refresh_enc = ?, expires_at = ? WHERE person_id = ?')
    .bind(await encrypt(env, t.access_token), await encrypt(env, t.refresh_token), t.expires_at * 1000, link.person_id).run();
  return t.access_token;
}

async function strava(token, path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
  if (res.status === 401) throw new StravaError('Strava no longer accepts the link. Connect again.');
  if (res.status === 429) throw new StravaError('Strava is busy (rate limit). It will try again next sync.');
  if (!res.ok) throw new StravaError(`Strava error ${res.status}`);
  return res.status === 204 ? null : res.json();
}

// ------------------------------------------------------------------ the runner's view

const parse = (s, d) => { try { return JSON.parse(s || ''); } catch { return d; } };

export async function view(env, db, personId) {
  const configured = stravaConfigured(env);
  const link = await linkOf(db, personId);
  if (!link) return { configured, connected: false };
  const out = { configured, connected: true, athlete: link.athlete_id, status: link.status || '', options: { ...DEFAULTS, ...parse(link.options, {}) }, gear_map: parse(link.gear_map, {}), gear: [] };
  try { out.gear = ((await strava(await accessToken(env, link), '/athlete'))?.shoes || []).map((g) => ({ id: g.id, name: g.name || 'Shoes', km: Math.round((g.distance || 0) / 100) / 10 })); } catch (err) { out.status = err.message; }
  return out;
}

export async function saveSettings(db, personId, b) {
  const link = await linkOf(db, personId);
  if (!link) throw new StravaError('Connect Strava first.');
  const opts = { ...DEFAULTS, ...parse(link.options, {}) };
  if (b.shoes !== undefined) opts.shoes = b.shoes === true;
  if (b.description !== undefined) opts.description = b.description === true;
  let map = parse(link.gear_map, {});
  if (b.gear_map && typeof b.gear_map === 'object') {
    map = {};
    for (const [shoe, gear] of Object.entries(b.gear_map).slice(0, 40)) if (gear) map[String(shoe).slice(0, 60)] = String(gear).slice(0, 40);
  }
  await db.prepare('UPDATE strava_links SET options = ?, gear_map = ? WHERE person_id = ?').bind(JSON.stringify(opts), JSON.stringify(map), personId).run();
  return { ok: true };
}

export async function disconnect(env, db, personId) {
  const link = await linkOf(db, personId);
  if (link) {
    try { await fetch(`${AUTH}/deauthorize`, { method: 'POST', headers: { Authorization: `Bearer ${await accessToken(env, link)}` } }); } catch { /* the link is dropped here either way */ }
  }
  await db.batch([
    db.prepare('DELETE FROM strava_links WHERE person_id = ?').bind(personId),
    db.prepare('DELETE FROM strava_pushed WHERE person_id = ?').bind(personId),
  ]);
  return { connected: false };
}

// ------------------------------------------------------------------ the push

const toMin = (hhmm) => { const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

// Strava's run for a Kestrel run: same day, started within 3 minutes, about the same distance.
export function matchRun(w, acts) {
  const start = toMin(w.start_local);
  const m = (w.raw_distance_mi ?? w.distance_mi) * 1609.344;
  return acts.find((a) => {
    const local = String(a.start_date_local || '');
    if (local.slice(0, 10) !== w.date || !/Run/.test(a.sport_type || a.type || '')) return false;
    const t = toMin(local.slice(11, 16));
    const closeInTime = start !== null && t !== null ? Math.abs(t - start) <= 3 : true;
    return closeInTime && (!m || !a.distance || Math.abs(a.distance - m) / m <= 0.03);
  }) || null;
}

// What goes in Strava's description: Kestrel's note on the run, and the day's splits on the hardest run of the day.
export function describe(w, day) {
  const bits = [];
  if (w.summary) bits.push(String(w.summary).trim().slice(0, 600));
  if (day?.splits && ['workout', 'race'].includes(w.category)) bits.push(`Splits: ${day.splits}`);
  return bits.length ? `${MARK}\n${bits.join('\n')}` : '';
}

// Decorates the runner's recent runs on Strava. Never throws: a sync must not fail because Strava did.
export async function pushRecent(env, personId) {
  if (!stravaConfigured(env)) return null;
  const db = env.DB;
  try {
    const link = await linkOf(db, personId);
    if (!link) return null;
    const opts = { ...DEFAULTS, ...parse(link.options, {}) };
    if (!opts.shoes && !opts.description) return { updated: 0 };
    const gearMap = parse(link.gear_map, {});
    const since = new Date(Date.now() - PUSH_DAYS * 86400000).toISOString().slice(0, 10);
    const runs = (await db.prepare(
      `SELECT w.strava_id, w.date, w.start_local, w.distance_mi, w.raw_distance_mi, w.category, w.summary FROM workouts w
       WHERE w.person_id = ? AND w.date >= ? AND w.category != 'crosstrain' AND w.strava_id LIKE 'intervals:%'
         AND NOT EXISTS (SELECT 1 FROM strava_pushed s WHERE s.person_id = w.person_id AND s.workout_id = w.strava_id)
       ORDER BY w.date DESC LIMIT ?`
    ).bind(personId, since, PUSH_PER_SYNC).all()).results;
    if (!runs.length) return { updated: 0 };
    const token = await accessToken(env, link);
    const acts = await strava(token, `/athlete/activities?after=${Math.floor(Date.parse(since + 'T00:00:00Z') / 1000) - 86400}&per_page=60`);
    let shoeOf = new Map();
    if (opts.shoes && shoeResolver && Object.keys(gearMap).length) {
      const person = await db.prepare('SELECT * FROM people WHERE id = ?').bind(personId).first();
      shoeOf = await shoeResolver(db, person, runs.map((r) => r.strava_id));
    }
    let updated = 0;
    for (const w of runs) {
      const a = matchRun(w, acts || []);
      if (!a) continue; // Strava has not got it yet (or it was never uploaded there): next sync
      const body = {};
      const gear = opts.shoes ? gearMap[shoeOf.get(w.strava_id)] : null;
      if (gear && a.gear_id !== gear) body.gear_id = gear;
      if (opts.description) {
        const full = (await strava(token, `/activities/${a.id}`)) || a;
        const day = await db.prepare('SELECT splits FROM training_days WHERE person_id = ? AND date = ?').bind(personId, w.date).first();
        const text = describe(w, day);
        // The runner's own words stay; Kestrel's block is added once.
        if (text && !String(full.description || '').includes(MARK)) body.description = [full.description, text].filter(Boolean).join('\n\n');
      }
      if (Object.keys(body).length) { await strava(token, `/activities/${a.id}`, { method: 'PUT', body: JSON.stringify(body) }); updated++; }
      await db.prepare('INSERT OR REPLACE INTO strava_pushed (person_id, workout_id, strava_activity_id, pushed_at) VALUES (?, ?, ?, ?)').bind(personId, w.strava_id, String(a.id), Date.now()).run();
    }
    await db.prepare("UPDATE strava_links SET status = 'ok', last_push_at = ? WHERE person_id = ?").bind(Date.now(), personId).run();
    return { updated };
  } catch (err) {
    console.error('strava push', personId, String(err));
    try { await db.prepare('UPDATE strava_links SET status = ? WHERE person_id = ?').bind(String(err.message || err).slice(0, 200), personId).run(); } catch { /* ignore */ }
    return { error: String(err.message || err) };
  }
}
