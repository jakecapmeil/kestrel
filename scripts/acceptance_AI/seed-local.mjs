// Builds a local test database for one team from a snapshot of what the athlete's own Kestrel AI connector returns
// (get_team_plan, get_events, get_my_workouts, get_profile), so personal-plan changes can be tried on real shapes
// without reading or writing the production database.
//   node scripts/acceptance_AI/seed-local.mjs <snapshot.json> <out.sql>
//   npx wrangler d1 execute kestrel_db --local --file <out.sql> -y
// snapshot.json: { team: { id, name, owner_id }, me: { id, name, settings, prs }, team_plan: <get_team_plan teams[0]>,
//   meets: [{ id, date, title }], workouts: [[date, miles, category], ...], coach_token }
// Every teammate is created with a name and their level only: no training, health or contact details.
import { readFileSync, writeFileSync } from 'node:fs';

const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('Usage: node scripts/acceptance_AI/seed-local.mjs <snapshot.json> <out.sql>'); process.exit(1); }
const snap = JSON.parse(readFileSync(src, 'utf8'));
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const row = (table, o) => `INSERT OR REPLACE INTO ${table} (${Object.keys(o).join(', ')}) VALUES (${Object.values(o).map(lit).join(', ')});`;
const now = Date.now();

// get_team_plan writes each day as "Workout 6 (3 WO) (1.5 WU 1.5 CD. ...) / race week: ... / taper: ...".
// Back to the plan format: { weeks: [{ miles, name }], days: [{ day, cells: [{ type, miles, shoes, notes }] }] }.
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function cell(text) {
  const t = String(text || '').trim();
  const m = t.match(/^(Easy|Recovery|Workout|Long run|Race|Shakeout|Cross-train|Rest|Off)\s*(.*)$/i);
  if (!m) return { type: 'Off', miles: '0', shoes: '', notes: '' };
  let [, type, rest] = m;
  if (/^rest$/i.test(type)) type = 'Off';
  if (/^long run$/i.test(type)) type = 'LR';
  let miles = '0';
  const num = rest.match(/^(\d+(?:\.\d+)?)\s*/);
  if (num) { miles = num[1]; rest = rest.slice(num[0].length); }
  const groups = [...rest.matchAll(/\(([^()]*)\)/g)].map((g) => g[1]);
  // A first group naming the work ("3 WO", "2 Race", "3AM, 6PM") belongs to the miles cell.
  if (groups.length && /\b(WO|R|Race)\b|\d\s*(AM|PM)/.test(groups[0]) && miles !== '0') miles = `${miles} (${groups.shift()})`;
  const notes = groups.join('. ');
  const shoes = (notes.match(/Shoes:\s*([^.]*)/) || [])[1] || '';
  return { type, miles, shoes: shoes.trim(), notes: notes.replace(/\.?\s*Shoes:\s*[^.]*/, '').trim() };
}
const levels = [...snap.team_plan.levels].sort((a, b) => a.weekly_miles - b.weekly_miles);
const plans = {};
levels.forEach((l, i) => {
  plans[i + 1] = {
    weeks: [{ miles: l.weekly_miles, name: 'No race' }, { miles: l.race_week_miles, name: 'Race week' }, { miles: l.taper_miles, name: 'Taper' }],
    days: DAYS.map((d) => ({ day: d, cells: String(l.days[d] || '').split(/\s*\/\s*(?:race week|taper):\s*/).slice(0, 3).map(cell) })),
    ref: { sessions: [] },
  };
});
const rankOf = (miles) => levels.findIndex((l) => l.weekly_miles === miles) + 1 || null;

const lines = ['PRAGMA defer_foreign_keys = ON;'];
for (const a of snap.team_plan.athletes) {
  const mine = a.id === snap.me.id;
  lines.push(row('people', { id: a.id, name: a.name, color: '#2a8fa8', created_at: now, age_ok: 1, plan_rank: rankOf(a.level_miles), settings: mine ? JSON.stringify(snap.me.settings || {}) : '{}', prs: mine ? JSON.stringify(snap.me.prs || {}) : '{}', coach_token: mine ? snap.coach_token : null, share_miles: 1 }));
}
lines.push(row('teams', { id: snap.team.id, name: snap.team.name, school: '', invite_code: 'local' + now.toString(36), created_by: snap.team.owner_id, created_at: now }));
for (const a of snap.team_plan.athletes) lines.push(row('team_members', { team_id: snap.team.id, person_id: a.id, role: a.id === snap.team.owner_id ? 'owner' : 'member', joined_at: now }));
lines.push(row('team_plans', { team_id: snap.team.id, data: JSON.stringify(plans), updated_by: snap.team.owner_id, updated_at: now }));
for (const m of snap.meets) lines.push(row('events', { id: m.id, team_id: snap.team.id, date: m.date, title: m.title, type: 'meet', kind: '', created_by: snap.team.owner_id, created_at: now }));
snap.workouts.forEach(([date, mi, category, sec], i) => lines.push(row('workouts', { id: `w_local_${i}`, person_id: snap.me.id, strava_id: `local:${i}`, date, sport: 'Run', category, distance_mi: mi, moving_sec: sec || Math.round(mi * 480), created_at: now, updated_at: now })));
writeFileSync(out, lines.join('\n') + '\n');
console.log(`Wrote ${out}: ${levels.length} levels, ${snap.team_plan.athletes.length} athletes, ${snap.meets.length} meets, ${snap.workouts.length} runs.`);
