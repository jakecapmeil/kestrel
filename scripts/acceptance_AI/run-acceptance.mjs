// The personal-plan acceptance check, run against a local `wrangler dev` seeded by seed-local.mjs:
// a phase, five weeks with Thursday threshold reps and 8-9 mi Sunday or post-meet long runs, the athlete's goals
// replaced, then get_plan_weeks and get_coach_context, and a before/after comparison of every teammate's plan.
//   node --no-warnings scripts/acceptance_AI/run-acceptance.mjs <mcp url> <local d1 sqlite file> <out.json>
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { loadPerson } from '../../src/train/coach.js';
import { planWeek } from '../../src/train/kai.js';

const [url, file, out] = process.argv.slice(2);
const sql = new DatabaseSync(file, { readOnly: true });
const stmt = (q) => { const st = sql.prepare(q); let a = []; const o = { bind: (...x) => { a = x; return o; }, first: async () => st.get(...a) ?? null, all: async () => ({ results: st.all(...a) }), run: async () => ({}) }; return o; };
const db = { prepare: stmt, batch: async () => [] };
let id = 0;
async function call(name, args = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) });
  const j = await r.json();
  const text = j.result?.content?.[0]?.text ?? JSON.stringify(j.error);
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { ok: !j.result?.isError, body };
}
const me = '6d2edf3d-90be-403d-9f15-35b78622e26e';
const WEEKS = ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'];
const teammates = sql.prepare("SELECT person_id FROM team_members WHERE team_id = 't_5c29fe3f2fc5f5ba36' AND person_id != ?").all(me).map((r) => r.person_id);
const plansOf = async () => {
  const outp = {};
  for (const p of teammates) {
    const person = await loadPerson(db, p);
    outp[person.name] = await Promise.all(WEEKS.map(async (w) => (await planWeek(db, person, w, '2026-11-30', null))?.days.map((d) => `${d.date} ${d.type} ${d.miles} ${d.plan_source}`)));
  }
  return { plans: outp, team_plan: sql.prepare('SELECT data FROM team_plans').get().data };
};

const log = {};
log.teammates_before = await plansOf();
const THRESH = { name: '3 x 1 mi @ Threshold', reps: [{ count: 3, distance_m: 1609, zone: 'Threshold', recovery: { type: 'jog', duration_s: 90 } }], warmup_mi: 2, cooldown_mi: 2 };
const q = [{ weekday: 'Thursday', session: THRESH }];
log.set_phase = await call('set_phase', { name: 'Indoor build', kind: 'base', start_week: '2026-11-30', end_week: '2026-12-28', focus: 'Base -> threshold: aerobic volume back to 40 mi with Thursday threshold reps', cutback_every_n_weeks: 4 });
const block = {
  start_week: '2026-11-30', reason: 'Indoor build: back to 35-40 mi with Thursday threshold reps and 8-9 mi long runs',
  weeks: [
    { target_miles: 35, week_type: 'race', long_run_mi: 8, quality: q },
    { target_miles: 38, week_type: 'build', long_run_mi: 8.5, quality: q },
    { target_miles: 40, week_type: 'build', long_run_mi: 9, quality: q },
    { target_miles: 40, week_type: 'build', long_run_mi: 9, quality: q },
    { target_miles: 30, week_type: 'cutback', long_run_mi: 8, quality: q },
  ],
};
log.set_plan_block_first_try = await call('set_plan_block', block);
log.set_plan_block_override = await call('set_plan_block', { ...block, override: true, reason: 'Jake asked for exactly these weeks: his usual 35-40 mi after a lighter November, long runs of 8-9 like his profile says' });
log.set_goals = await call('set_goals', { replace: true, goals: [
  { title: 'Mile 4:37 (CMU walk-on)', kind: 'race', event: '1600', target: '4:37', target_date: '2027-05-31', main: true, why: 'CMU walk-on standard', milestones: [{ label: 'Walk-on standard', target: '4:36-4:38', by_date: '2026-12-19' }] },
  { title: '800 2:00', kind: 'race', event: '800', target: '2:00', target_date: '2027-06-15', main: false },
] });
log.get_plan_weeks = await call('get_plan_weeks', { from: '2026-11-30', to: '2026-12-28' });
log.get_coach_context = await call('get_coach_context');
log.teammates_after = await plansOf();
log.teammates_unchanged = JSON.stringify(log.teammates_before) === JSON.stringify(log.teammates_after);
log.other_overrides = sql.prepare('SELECT (SELECT COUNT(*) FROM athlete_plan_weeks WHERE athlete_id != ?) AS weeks, (SELECT COUNT(*) FROM athlete_plan_days WHERE athlete_id != ?) AS days').get(me, me);
writeFileSync(out, JSON.stringify(log, null, 2));
console.log(`phase ${log.set_phase.ok}; block first try ok=${log.set_plan_block_first_try.ok}; with override ok=${log.set_plan_block_override.ok}; goals ok=${log.set_goals.ok}; weeks ok=${log.get_plan_weeks.ok}; context ok=${log.get_coach_context.ok}; teammates unchanged=${log.teammates_unchanged}`);
