// A mile lap inside a workout beats the mile PR on file and is found as a PR; slower laps and warm-ups are not.
import { computeFitness } from '../src/train/fitness.js';
import { activityFacts } from '../src/train/runfacts.js';

const today = '2026-11-20';
const base = { id: 1, prs: JSON.stringify({ '1600': { time: '4:45', date: '2026-05-01' } }), sex: 'm' };
const run = (laps, extra = {}) => ({ strava_id: 'w1', date: '2026-11-18', name: 'Workout', category: 'workout', distance_mi: 5, raw_distance_mi: 5, moving_sec: 2100, elapsed_sec: 2300, avg_hr: 160, max_hr: 190, laps: JSON.stringify(laps), ...extra });
const cands = (w) => computeFitness({ person: base, workouts: [w], days: [], maxHr: 195 }, today).pr_candidates.filter((c) => c.event === '1600');
let bad = 0;
const ok = (c, msg) => { if (!c) { console.error('FAIL', msg); bad++; } };

const fast = cands(run([{ m: 1609, s: 490 }, { m: 1609, s: 279 }, { m: 1609, s: 480 }]));
ok(fast.length === 1 && fast[0].sec > 277 && fast[0].sec < 280, 'a 4:39 mile lap inside a workout is a PR candidate');
ok(!cands(run([{ m: 1609, s: 490 }, { m: 1609, s: 300 }, { m: 1609, s: 480 }])).length, '5:00 does not beat 4:45');
ok(!cands(run([{ m: 1609, s: 490 }, { m: 1609, s: 495 }])).length, 'a warm-up mile is not a PR');
ok(cands(run([], { distance_mi: 1, raw_distance_mi: 1, moving_sec: 281, elapsed_sec: 285 })).length === 1, 'a mile saved as its own activity is a PR');

const f = activityFacts({ id: 1, category: 'workout', miles: 5, sec: 2100, laps: [{ m: 1609, s: 490 }, { m: 1609, s: 279 }], pr_sec: { '1600': 285 } }, { maxHr: 195 });
ok(f.flags.includes('new_pr') && /New mile PR/.test(f.findings[0]), 'the report facts call it a mile PR');
if (bad) process.exit(1);
console.log('lap PR checks passed');
