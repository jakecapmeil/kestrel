# Editing Kestrel's model weights directly

December 2026. The question: can the built-in models get better if their weights are edited one by one, the way [vla-weight-editing](https://github.com/jakecapmeil/vla-weight-editing) edits robot policies, with no retraining? The code is in [`research/weight-edits/`](../research/weight-edits/). One edit shipped: KestrelPredict-Short v1.2. The fitted Riegel and the VDOT range stay candidates in [`models/candidates/`](../models/candidates/).

## Short answer

- **KestrelPredict-Lite has nothing to fix.** I scanned all 150 trees for out-of-sample errors. I tested every slice and every leaf, plus how the app feeds the model. Every check came back clean. A planted-fault control shows the scan would have found any single leaf that was off by 2% or more. I tried two edits. Neither beat the shipped file on the confirmation split, so neither ships.
- **KestrelPredict-Short was too slow for high-school sprinters; v1.2 ships.** I moved 15 intercepts, the `a` of every pair line that predicts the 100, 200 and 400 m. On Ontario runners the model never saw, 100 m error fell from 3.31% to 2.78% and 200 m from 2.57% to 2.43%. The 400 m improved slightly, but its CI touches zero. Wind does not explain the offset. College 400 m did not get worse.
- **Riegel's 1.06 exponent is wrong for school runners at 800-3200 m.** The closed-form fit is 1.153. It cut held-out error from 5.51% to 3.63% on Ontario teens and from 4.04% to 3.58% on college runners. Past 3200 m it is worse, so it is a per-event model. It does not beat the default, KestrelPredict-Lite (3.44% against 3.11% on the same held-out college races), so it stays a candidate.
- **VDOT's range was a guess, and it is too narrow for teens.** Its 80% range covered 70% of Ontario races. A fitted width of 0.0422 brings that to 78%. College coverage rises to 84%, slightly over the target.

## How the editing was done

These are the rules from vla-weight-editing (`PROJECT.md`, `editor/README.md`), applied to these models:

- **Only weight values change.** The evaluators in `src/models.js`, the features and the input handling stay fixed. The numpy copies of the Lite, Riegel and VDOT evaluators match `src/models.js` to about 1e-15 on 300 races each. Short runs through `src/models.js` itself. Every candidate file passes `validateModel`.
- **No gradients, optimisers or finite-difference search.** Where a number is fitted, it is a closed-form estimate, and its name says so: a weighted median, a quantile, a shrunk median offset. The [mechanisms note](https://github.com/jakecapmeil/vla-weight-editing/blob/main/research_notes/General%20robot%20policy%20weight%20editing/mechanisms.md) calls this "gradient-free, data-dependent supervised parameter fitting", not hand-editing.
- **Diagnose, then edit.** Each edit starts from a failure measured on a development split.
- **Confirm on data the fit never saw.** Every result is paired on the same races, with athlete-clustered bootstrap CIs.
- **Controls.** Each edit is also run the wrong way: the same step with the opposite sign. It stands in for the project's matched-norm random-direction arm. There is also a planted-fault positive control (S4/R2). It plants a known defect, then repairs it blind, so a clean scan of the real model means something.
- **Every attempt is reported,** including the ones that did nothing.

Ideas taken from the papers the project builds on:

- **Stranghöner (2026) and MIT's Experiment 4:** look for a localized cause before editing.
- **Abbas & Seraj (2026):** found a scalar bias edit neutral, which is why the Lite slice offsets were tested before anything was shifted.
- **Gupta et al. (2024), preservation:** the 1600/3200 threshold edit keeps every other prediction exactly, and the Short edit was checked for retention on college runners.
- **The MIT Gemma follow-up:** a controlled negative result is still a result.

## Data and splits

Both datasets were downloaded fresh and match the sha256 in hawks `DATASETS.md`. They stay outside the repo. All splits are frozen seeds from the original training code or set before any results were seen.

| Split | What it is | Used for |
|---|---|---|
| NRCD pool (66,529 races) | 80% of athletes, Lite's training data | nothing (in-sample) |
| NRCD **DEV-A** (6,629) / **DEV-B** (4,428) | test athletes who are not in the frozen test, any date: never trained on, never scored before. Split 60/40 by athlete. | A: every diagnosis and fit. B: confirmation. |
| NRCD frozen test (2,594) | Lite's published test | reproducing Lite v1.1's published 4.386% exactly; scoring Riegel and VDOT once |
| Ontario train / holdout halves | high-school finalists 2013-2026 | Riegel and VDOT were fit on neither half and Short on the train half only, so the holdout is clean for all three. Lite v1.1 was fit on both halves, so Ontario says nothing about Lite. |

## KestrelPredict-Lite v1.1: no defect found

| Check (DEV-A unless noted) | Result |
|---|---|
| Median residual by surface and by distance (n ≥ 40) | Within ±0.5% on every track and indoor slice. The XC mean is +0.7%, but that is right-skew (bad days); the XC median is -0.08%. A 1% offset on a 400-race slice gives t ≈ 4, so it would show. |
| Do the later trees still help? | MAE with 50 / 100 / 150 trees: 4.415 / 4.358 / 4.341%. Nothing to prune. |
| Leaf scan: each of 1,001 leaves with 60+ races, sign test on its residuals | 0 leaves at \|z\| > 4. The five largest do not replicate on DEV-B. |
| Positive control: plant a ±1/2/4% fault in one leaf, three seeds each, repair blind from DEV-A | Every 2% and 4% fault found and repaired: recovery 0.83-1.04 on DEV-B, edit 0.70-1.06x the fault's inverse. One of three 1% faults found. |
| Kestrel labels every input `track` (`fitness.js`) | No cost. On races with indoor results in the history, error is slightly *lower* than with true surfaces: -0.13 points [-0.22, -0.06]. |
| **Edit tried:** 1600 m routed as the mile and 3200 m as 2 miles (4 tree thresholds that sit in 0.6% distance gaps) | No other prediction changes. On the 1600/3200 races themselves, DEV-A 4.28% → 4.28% and DEV-B 3.27% → 3.26%. Null, not shipped. |
| **Edit tried:** recalibrate the 12 range cells from out-of-sample residuals | DEV-B coverage 80.2% → 80.8%, interval score 21.54 → 21.57 (slightly worse). The shipped ranges are already calibrated. Not shipped. |

## KestrelPredict-Short: teen sprint lines (v1.2, shipped)

The diagnosis is on the Ontario training half. Sources are each runner's bests from the same championship, 1-5 days earlier, so improvement during the season can't look like a pair-line error. The v1.1 lines run slow for teens even on the half they were fitted with: 100 m -3.45%, 200 m -0.71%, 400 m -1.87%. The elite marks dominate the fit.

**It is not wind.** Ontario 100 and 200 m races have wind readings, from -3.8 to +10 m/s. I recomputed the offsets with only legal-wind targets (≤ +2.0 m/s, recorded): 100 m -3.62% (train) and -2.71% (holdout). With every 100 and 200 m time corrected to still air, using the dataset's own column, they are -2.99% and -4.12%. The 200 m stays between -0.5 and -1.0%. The shipped δ for the 100 m (-2.16%) is smaller than every one of these.

**Edit:** add δ to `a` of every pair whose target is that event. δ is the median offset shrunk by n/(n+30): 100 m -2.16%, 200 m -0.65%, 400 m -1.24%. The inverse-variance weights over a target's pairs sum to 1, so this moves each prediction by exactly δ. 15 numbers change.

Results on the Ontario holdout half, never fitted. "Same meet" means sources from the same championship; "any" means anything in the last two years, as Kestrel sees it.

| Target | Sources | n | MAE v1.1 → v1.2 | Paired difference | Wrong-way control |
|---|---|---|---|---|---|
| 100 m | same meet | 70 | 4.87% → 3.85% | -1.01 [-1.50, -0.46] | +1.79 |
| 100 m | any | 204 | 3.31% → 2.78% | -0.53 [-0.82, -0.25] | +1.47 |
| 200 m | same meet | 412 | 2.63% → 2.45% | -0.18 [-0.25, -0.11] | +0.31 |
| 200 m | any | 519 | 2.57% → 2.43% | -0.14 [-0.20, -0.08] | +0.27 |
| 400 m | same meet | 97 | 3.24% → 2.96% | -0.28 [-0.51, 0.00] | +0.61 |
| 400 m | any | 402 | 3.52% → 3.40% | -0.13 [-0.25, 0.00] | +0.41 |

The 400 m gains are small, and both CIs reach zero.

On college runners, NRCD 400 m from flat PRs, error went 5.10% → 5.00% (-0.10 [-0.20, 0.00]). This check is in-sample, because NRCD PBs were part of v1.1's fit. There is no non-elite adult 100/200 m data, so the effect on adult sprinters is untested. The 3000 m runs +0.8% for teens too, but Short does not serve the 3000 in Kestrel, so it was left alone.

## Riegel: a fitted exponent for school distances (candidate `riegel-school`, not shipped)

The fit uses DEV-A and the Ontario train half, 3,488 flat races, scoring each race from the athlete's nearest PR as the app does.

- **Exponent:** 1.153. This is the |ln(d2/d1)|-weighted median of each race's implied exponent, which is the exact minimiser of log-time MAE.
- **Range:** sd 0.0353, the 80% quantile.

| Held out | n | MAE 1.06 → 1.153 | Paired difference | 80% coverage | Wrong-way control (0.967) |
|---|---|---|---|---|---|
| NRCD DEV-B | 810 | 4.04% → 3.58% | -0.46 [-0.73, -0.23] | 81.2% → 80.6% | +1.75 |
| NRCD frozen test | 1,036 | 3.80% → 3.57% | -0.23 [-0.42, -0.05] | 81.2% → 78.6% | +1.35 |
| Ontario holdout | 2,315 | 5.51% → 3.63% | -1.87 [-2.02, -1.72] | 70.9% → 78.6% | +2.92 |

The gain comes from predictions across distances. When the nearest PR is at a different distance (|ln d2/d1| ≥ 0.5), error falls from 7.41% to 4.16%. 1500 m → 3000 m (n=388) improves from 5.17% to 2.98%, and 1500 m → 800 m (n=465) from 7.60% to 3.13%.

**The exponent depends on distance, and one number can't follow it:**

- 3000 m → 5000 m implies 1.075, and 1.153 is worse there (2.48% → 4.28%).
- On 5000 m targets overall it is worse: 3.59% → 3.87%.
- On 10,000 m and half-marathon targets it is much worse: 4.86% → 8.72%.

So `riegel-school` is for the `race:800`, `race:1600` and `race:3200` slots only. The fitted numbers came first; this scope was set afterwards, from the held-out breakdown above. Leave the 5K and up on another model. The classic `riegel.json` is unchanged; it is the published formula.

**Against the default.** On the same held-out NRCD races at 3200 m and under, KestrelPredict-Lite is more accurate: 3.11% against 3.44% on DEV-B (fitted Riegel minus Lite +0.34 [+0.17, +0.50]) and 3.00% against 3.52% on the frozen test. Lite sees the athlete's whole history; Riegel sees only the nearest flat PR, as in the app. Ontario can't settle it for teens, because Lite was fitted on both halves. So `riegel-school` is a better Riegel, not a better default. It was briefly promoted to a built-in and then held back: a model called "school fit" would invite coaches to pick it over the more accurate default. The file is in `models/candidates/` for anyone who wants a plain formula.

## VDOT: the range only (`models/candidates/vdot.json`, not shipped)

Daniels' curves are published equations, so only `sd` is free. The 80% quantile on the same fitting set gives sd 0.0422, up from 0.035. Point predictions are unchanged.

| Held out | 80% coverage | Interval score |
|---|---|---|
| Ontario holdout (teens) | 70.3% → 77.8% | 23.28 → 22.54 |
| NRCD DEV-B | 78.4% → 84.2% | 19.32 → 19.42 |
| NRCD frozen test | 77.0% → 83.5% | 18.30 → 18.32 |

It is better for high-school runners and slightly too wide for college runners. Kestrel is for school teams, so I'd take it, but it is a judgement call.

## Not touched

| Model | Why |
|---|---|
| KestrelPredict-Marathon, Tanda | The BMClab logs (155 MB) were not downloaded. Tanda is a published formula; at most its `see_sec` could be calibrated. |
| Van Cortlandt flat factor | No paired data. NRCD has no Van Cortlandt races, and `model-research.md` is right that invented numbers would be worse. |
| The `llm` card | It is a card that points at weights hosted elsewhere; no weights are in the repo. |

## Caveats

- NRCD's frozen test has now been scored many times (hawks `RESULTS.md` counted 8 before this). Treat its numbers as development-level. DEV-B and the Ontario holdout are the clean confirmations.
- Ontario races are championship finals, held a few days to three weeks apart. Kestrel's PRs come from whole seasons, so expect smaller gains than the "same meet" rows show.
- The Short and Riegel edits are fitted on teens plus college runners. Adult and elite users were not the target.

## Reproduce

See [`research/weight-edits/README.md`](../research/weight-edits/README.md). The whole study runs in a few minutes on a laptop.

## What shipped

- `models/kestrelpredict-short.json` is v1.2. `npm run check` still compares it with the original code's v1.1 reference predictions, moved by exactly the three offsets, so the evaluator parity holds and nothing else changed. v1.1 is kept in `research/weight-edits/baseline/` so the study reruns from the same file.
- `models/candidates/riegel-school.json` is not shipped (see above).
- `models/candidates/vdot.json` is not shipped.
