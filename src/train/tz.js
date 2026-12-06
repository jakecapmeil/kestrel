import { AsyncLocalStorage } from 'node:async_hooks';

// Each runner's "today" is their own calendar day. The app sends the phone's time zone with every call (X-Kestrel-TZ);
// it is kept in the person's settings so the AI connectors and the hourly cron, which have no phone, use it too. Until a
// runner has one, it is New York (where Kestrel started). The zone for the work under way lives in an AsyncLocalStorage
// scope, so every todayInTz() deep in the code follows it without being handed it.
export const DEFAULT_TZ = 'America/New_York';
const tzScope = new AsyncLocalStorage();
const tzOk = new Map();
// A real IANA zone, or null. An unknown zone would make Intl throw on every date, so it never gets in.
export function validTz(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64 || !/^[A-Za-z0-9_+\-\/]+$/.test(tz)) return null;
  if (!tzOk.has(tz)) {
    let ok = false;
    try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); ok = true; } catch { /* not a zone */ }
    if (tzOk.size > 500) tzOk.clear();
    tzOk.set(tz, ok);
  }
  return tzOk.get(tz) ? tz : null;
}
export function currentTz() {
  return tzScope.getStore()?.tz || DEFAULT_TZ;
}
// Run fn with tz as "here" (an invalid or missing zone means New York). Nested scopes don't leak out.
export function withTz(tz, fn) {
  return tzScope.run({ tz: validTz(tz) }, fn);
}
// Inside a scope that has no zone yet (a connector or cron call): use this one.
export function adoptTz(tz) {
  const s = tzScope.getStore();
  const v = validTz(tz);
  if (s && v && !s.tz) s.tz = v;
}
export async function storedTz(db, personId) {
  if (!personId) return null;
  const row = await db.prepare("SELECT CASE WHEN json_valid(settings) THEN json_extract(settings, '$.tz') END AS tz FROM people WHERE id = ?").bind(personId).first().catch(() => null);
  return validTz(row?.tz);
}
// For one runner at a time outside a request (the cron): their own zone.
export async function inPersonTz(db, personId, fn) {
  return withTz(await storedTz(db, personId), fn);
}
// The calendar day (YYYY-MM-DD) an instant falls on, here (or in tz).
const fmts = new Map();
export function todayInTz(date = new Date(), tz = currentTz()) {
  const zone = validTz(tz) || DEFAULT_TZ;
  if (!fmts.has(zone)) fmts.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return fmts.get(zone).format(date);
}
