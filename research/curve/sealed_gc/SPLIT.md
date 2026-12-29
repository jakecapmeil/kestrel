2026-12-29. Fixed before any athlete in scan2 was opened.
dev  = every athlete in scan.jsonl.gz (seen already), plus scan2 athletes whose sha256(id)[0:8] mod 10 is 0-5
test = scan2 athletes whose sha256(id)[0:8] mod 10 is 6-9. Sealed: scored once, with a frozen model.
Targets are picked without heart rate: distance, moving/elapsed time and pace against the runner's nearby runs only.
Max heart rate comes from earlier runs only.
Changed on dev runners only, 12:30, test never opened: targets are 5 km, 10 km, half and marathon only (15 km and 10 miles were mostly training runs).

2026-12-29 14:25, changed on dev runners only, test never opened:
- Input races are labelled from runs before the target day only, and are at least 28 days old. The target rule itself is unchanged.
- Max heart rate: near the top of the runner's 1-minute and 5-minute peaks, bounded by age. With only the newest few runs visible it comes from those few or the age.
FROZEN DESIGN (nothing below changes after the final cross-validation):
- Scan stops at the end of the list or at 15:05 today, whichever is first. Then dev and test are built once from what is there.
- Door: races only = race curve v6 untouched. Runs, with or without races = sense.py + trees' clue. With a race and fewer than 3 runs, a ramp min(1, runs/3) in ln time between the two (median and both range ends).
- The trees' clue is left out when there is no race and 3 runs or fewer (THIN = 3).
- The curve hears heart rate only with no race and 5 runs or fewer (CURVE_HR = 5). The trees always do.
- Training: 10 epochs, seed 0, then 6 epochs for the trees' trust alone.
MAIN COMPARISONS on test, paired by runner, 95% ranges:
 1. races -> races + all runs (door)   2. heart rate at 3 runs, without and with a race (door; and the raw model)   3. door against one set of trees and against the router, every row.
Everything else is secondary. Scored once.

2026-12-29 15:04, after an outside review, on dev runners only; test never opened. These replace the lines above where they differ:
- The scan ended at 15:02 (its own time limit), 5,991 athletes read.
- The same person under two ids: 20 of 474 dev runners were copies. Copies are dropped, and a test runner who is also a dev runner is dropped from test (data_gc.py once()).
- Opponents made fair: the Riegel line and the trees' starting point use races of any age (they forgot races older than 90 days, which made most of the door's lead on "one race + few runs"); early stopping is off everywhere; each router set trains only on runners who have its inputs, with smaller trees.
- Max heart rate never uses the runs taken to be races.
- New lines reported with comparison 1: races capped at the best whole run of the last 28 days (targets beat all of those by the way they are picked); split by whether a race-like run lies in those 28 days; and the same frozen models on `fair` targets, picked by looking only at runs from the target day on.
- A block with the same runs in every row is reported beside the main table.

2026-12-29 15:27, after the third reviewer, on dev runners only; test never opened. FINAL DESIGN, replacing the door and training lines above:
- Door with any runs = the curve (sense.py, no trees inside) moved HALF WAY to the trees' answer; the range is the curve's own. The step is measured at 5 km, 10 km and the half, read off between them and kept level outside. No learned trust, no THIN rule.
- The trees = four sets, by race or no race and heart rate or none, each over every log size.
- Unchanged: races only = v6 untouched; the ramp min(1, runs/3) from v6 with a race; the curve hears heart rate only with no race and 5 runs or fewer; 10 epochs, seed 0.
- Solver: up to 60 steps (20 was too few for some runners); with two run clues or fewer no clue may be called wrong.
- Duplicates: every test runner who matches ANY dev runner is dropped first, then the shorter copy inside each split.
- MAIN COMPARISONS unchanged (1, 2, 3 above). Added column: the curve alone, without the trees.
- Known before the test and not to be tuned further: ranges a little wide on long logs; one ride saved as a run can fool the trees.
2026-12-29 15:38: ties between a run's two clues at the 170-clue cut are now broken the same way everywhere (stable sort); dev and test rebuilt, everything after them rerun. Test not opened.
2026-12-29 15:47: final model runs/sense.pkl, sha256 21a305a236022de3c67adfe779cb7f3fc8881298c652bd21aa693b636ca73a16, fitted on 1,452 targets of 435 runners. Next step: the sealed runners, once.
2026-12-29 15:50: code committed as e131b35. Opening the sealed runners now.
2026-12-29 15:57: sealed runners scored once (gc/score_test.txt). They are spent.
