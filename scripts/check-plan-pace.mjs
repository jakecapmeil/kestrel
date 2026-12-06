// An easy-type day is judged on pace too (log.js dayPlanTag): run well faster than the pace the plan gave, or two miles
// or more at steady pace or faster by the runner's own paces, and it is not "On plan". The 2026-12-05 case is real: a
// "Long run 7.5, Easy 8:00-8:45/mi" day run as 8.01 mi at 6:58 with four miles at 6:05-6:25 used to be "On plan".
// Also the shoes a planned day shows (shoes.js): the runner's own pairs for that kind of day, not the team plan's column,
// and none when the day's notes already say which.
// Run: node --no-warnings scripts/check-plan-pace.mjs
import assert from 'node:assert/strict';
import { dayPlanTag } from '../src/train/log.js';
import { plannedPaceOf, fastStretch } from '../src/train/grade.js';
import { shoesForDay } from '../src/train/shoes.js';

// The plan's words -> a pace range in seconds per mile.
assert.equal(plannedPaceOf('Long run', '7.5', 'MEDIUM. Easy 8:00-8:45/mi.'), '480-525');
assert.equal(plannedPaceOf('Easy', '8:00 to 8:45 per mile'), '480-525');
assert.equal(plannedPaceOf('Easy', '4:58-5:26/km'), '480-525');
assert.equal(plannedPaceOf('Recovery', 'easy @ 8:30/mi'), '500-520');
assert.equal(plannedPaceOf('Workout', '5 x 1K @ 3:30-3:35'), '', 'a workout day\'s paces are for its reps');
assert.equal(plannedPaceOf('Easy', 'team run 6:00-7:30 am'), '', 'a time of day is not a pace');
assert.equal(plannedPaceOf('Easy', 'Strides'), '');
assert.equal(plannedPaceOf('Easy', '1:00-2:00'), '', 'too fast to be a pace');

const VO2R = 61.7; // the runner's race VO2max (Easy 6:57-7:40, Steady 6:11)
const lapsOf = (list) => JSON.stringify(list.map(([m, s, hr]) => ({ m, s, hr })));
const dec5 = {
  category: 'easy', distance_mi: 8.01, moving_sec: 3348, avg_hr: 157, temp_f: 60.3, dew_point_f: 49.3, elev_gain_ft: 148,
  planned_type: 'Long run', planned_miles: 7.5, planned_pace: '480-525',
  laps: lapsOf([[1609, 457.4, 115], [1609, 431.1, 164], [1609, 373.2, 177], [343, 90.8, 174], [1609, 364.5, 178], [324, 90.8, 147],
    [1609, 385.1, 171], [323, 91.1, 142], [1609, 378.9, 170], [1609, 511.2, 151], [641, 198.5, 150]]),
};
const st = fastStretch(dec5, VO2R);
assert.ok(st.steady_m >= 6000 && st.steady_m <= 6500, `four miles at steady pace or faster: ${st.steady_m}`);
assert.ok(st.tempo_m < 3200, `not two miles at tempo: ${st.tempo_m}`);

let tag = dayPlanTag([dec5], 8.01, 3, VO2R);
assert.equal(tag.tone, 'off', JSON.stringify(tag));
assert.equal(tag.reason, 'Faster than planned: 6:58/mi for 8:00–8:45');
assert.equal(tag.planned, 'Long run 7.5 mi');
// A long run's fast miles can be the plan (a fast finish): without a planned pace it is judged on miles alone.
assert.equal(dayPlanTag([{ ...dec5, planned_pace: null }], 8.01, 3, VO2R).tone, 'on');

// The same run on an easy day: the planned pace and the runner's own paces both catch it.
const easy5 = { ...dec5, planned_type: 'Easy', planned_miles: 8 };
tag = dayPlanTag([easy5], 8.01, 3, VO2R);
assert.equal(tag.tone, 'off', JSON.stringify(tag));
assert.equal(tag.reason, 'Faster than planned: 6:58/mi for 8:00–8:45, 4 mi at steady pace or faster');
// Not stamped yet (planned_pace null): the runner's own paces still catch it.
tag = dayPlanTag([{ ...easy5, planned_pace: null }], 8.01, 3, VO2R);
assert.equal(tag.tone, 'close', JSON.stringify(tag));
assert.equal(tag.reason, '4 mi at steady pace or faster');
// No fitness and no planned pace: nothing to judge pace by, as before.
assert.equal(dayPlanTag([{ ...easy5, planned_pace: '' }], 8.01, 3, null).tone, 'on');

// The runner's real easy days that week stay on plan.
const nov30 = {
  category: 'easy', distance_mi: 6.51, moving_sec: 3123, avg_hr: 145, temp_f: 51.8, dew_point_f: 36.2, elev_gain_ft: 156,
  planned_type: 'Easy', planned_miles: 6.5, planned_pace: '480-525',
  laps: lapsOf([[1609, 486.4, 137], [1609, 478.3, 148], [1609, 477.8, 151], [1609, 479, 150], [1609, 507.6, 142], [1609, 481.8, 150], [824, 223.7, 144]]),
};
assert.deepEqual(dayPlanTag([nov30], 6.51, 2, VO2R), { tone: 'on', label: 'On plan', reason: 'Easy 6.5 mi', planned: 'Easy 6.5 mi' });
// 15 s a mile of slack: 7:50 against 8:00-8:45 is fine.
assert.equal(dayPlanTag([{ ...nov30, moving_sec: 6.51 * 470 }], 6.51, 2, VO2R).tone, 'on');
// 30 s faster: close.
assert.equal(dayPlanTag([{ ...nov30, moving_sec: 6.51 * 450 }], 6.51, 2, VO2R).tone, 'close');
// Strides (short laps) are not a stretch.
const strides = { ...nov30, laps: lapsOf([[1609, 486, 140], [1609, 480, 145], [1609, 478, 148], [1609, 479, 150], [100, 16, 160], [100, 16, 162], [100, 15, 165], [100, 16, 166], [1609, 485, 150]]) };
assert.equal(dayPlanTag([strides], 6.51, 2, VO2R).tone, 'on');
// Distance still counts as before.
assert.equal(dayPlanTag([{ ...nov30, planned_miles: 5 }], 6.51, 2, VO2R).reason, 'Long by 1.5 mi');
// A workout day is not judged by the easy-day pace rules.
const wo = { ...dec5, category: 'workout', planned_type: 'Workout', planned_miles: 8, planned_pace: '' };
assert.equal(dayPlanTag([wo], 8.01, 7, VO2R).tone, 'on');

// Shoes: the 2026-12-01 day showed the team plan's "Rebel" under notes that said "Shoes: Pegasus + Streakfly".
const own = [
  { name: 'Vomero Plus', since: '2026-11-30', uses: ['easy', 'long'] }, { name: 'Pegasus Plus', since: '2026-11-30', uses: ['warmup'] },
  { name: 'Streakfly', since: '2026-11-30', uses: ['workout'] }, { name: 'Victory 2', since: '2026-11-30', uses: ['race'] },
  { name: 'Old Pegs', since: '2025-01-01', retired: '2026-11-29', uses: ['warmup'] },
];
assert.equal(shoesForDay('Workout', '2026-12-01', 'Rebel', '1.5 WU 1.5 CD. Shoes: Pegasus + Streakfly', own), '', 'the notes say it');
assert.equal(shoesForDay('Workout', '2026-12-08', 'Rebel', '1.5 WU 1.5 CD', own), 'Pegasus Plus + Streakfly');
assert.equal(shoesForDay('Race', '2026-12-12', 'Spikes, 1080', '', own), 'Pegasus Plus + Victory 2');
assert.equal(shoesForDay('Long run', '2026-12-05', '1080', '', own), 'Vomero Plus');
assert.equal(shoesForDay('Shakeout', '2026-12-04', '', '', own), 'Pegasus Plus');
assert.equal(shoesForDay('Off', '2026-12-06', '1080', '', own), '');
assert.equal(shoesForDay('Workout', '2026-11-20', 'Rebel', '', own), 'Old Pegs', 'pairs worn then, not now');
assert.equal(shoesForDay('Workout', '2026-12-08', 'Rebel', '', []), 'Rebel', 'no shoes of their own: the plan\'s');
assert.equal(shoesForDay('Easy', '2026-12-08', '1080', '', [{ name: 'Anything', uses: [] }]), 'Anything', 'a pair for anything');

console.log('plan pace and day shoe checks passed');
