# Kestrel model cards

The built-in models, as open weights. Each `.json` file here is the complete model: download it, read it, retrain it, upload a new version through the Model hub. The file format is in [../MODELS.md](../MODELS.md). They were trained in the [Kestrel repository](https://github.com/jakecapmeil/hawks/tree/main/research/hawkspredict), where the training scripts and full results are (`RESULTS.md`, `DATASETS.md`).

Unless stated otherwise, errors below are mean absolute percentage errors in race time. Some evaluation sets have been reused during development.

## KestrelPredict-Lite v1.1 (`kestrelpredict-lite.json`)

- **Task:** race time for 800 m and up (track, cross country, road), from any earlier results.
- **How:** a weighted-Riegel baseline from the athlete's results, plus 150 gradient-boosted trees (6,450 parameters) that correct it from distance, time and surface only (never dates, so undated PRs work). 80% ranges come from held-out residuals, by how many distance buckets the athlete has and the target distance.
- **Trained on:** NRCD v2.1.0 collegiate results 2003-2026 (Zenodo record 22077479; see the licence note) and Ontario high-school championship finals 2013-2026 (Mendeley Data 7rxh2z7vrc, CC BY 4.0).
- **How good:** 4.39% on the frozen NRCD test set (95% CI 4.12-4.69). On teen-like inputs, v1.1 moved predictions by about 1-2% from v1. On Ontario finals its average bias is within ±1% in every grade and sex group.
- **Limits:** trained mostly on college runners and championship finalists. It hasn't been scored on a fresh set of real high-school races yet. That scoring starts with the 2026 season. Without a sex given, it averages the male and female predictions and keeps the wider range.
- **Weights licence:** CC BY 4.0. Credit NRCD (Zenodo 22077479) and the Ontario championship dataset (Mendeley 7rxh2z7vrc).
- **Licence note:** Zenodo lists NRCD v2.1.0 as CC BY-NC 4.0, while the datasheet inside the download says CC BY 4.0. Until its authors settle that, treat these weights as non-commercial, or refit on v2.0.0, which is CC BY 4.0 in both places. KestrelPredict-Short uses the same data.

## KestrelPredict-Short v1.2 (`kestrelpredict-short.json`)

- **Task:** 400 m, 600 m, 1000 m and steeplechase. 100 m and 200 m need a sprint PR to predict from.
- **How:** for every pair of events, a line `ln t_target = a + b ln t_source + c male` with its residual SD. Up to three nearest known events are combined by inverse variance, and the range is inflated by a cross-validated factor.
- **v1.2 (December 2026):** v1.1's lines ran slow for high-school sprinters, because elite marks dominate the fit. v1.2 moves the intercept `a` of the 15 lines that predict the 100, 200 and 400 m by -2.16%, -0.65% and -1.24%, the shrunk median offset on the Ontario training half. Nothing else changed: the 600, 1000 and steeple predictions are exactly v1.1's. See [docs/weight-edits.md](../docs/weight-edits.md).
- **Trained on:** World Athletics all-time top lists (best mark per athlete and event, elite), NRCD collegiate PBs (CC BY 4.0) and the training half of the Ontario finalists (CC BY 4.0).
- **How good:** v1.1's cross-validated error runs from 0.95% (600 m) to 3.6% (400 m) per event, below Riegel's on every event (Riegel: 2.4-10.8%; [RESULTS.md](https://github.com/jakecapmeil/hawks/tree/main/research/hawkspredict/RESULTS.md), exp13). On Ontario high-school runners neither version was fitted on, v1.2 cut 100 m error from 3.31% to 2.78% and 200 m from 2.57% to 2.43%. The 400 m moved from 3.52% to 3.40%, within noise. College 400 m went from 5.10% to 5.00%, an in-sample check (NRCD PBs were in the fit).
- **Limits:** the effect on adult non-elite sprinters is untested; there is no open data for them.
- **Weights licence: unclear.** The World Athletics list copy it was fitted on (Kaggle `mexwell/world-athletics-database`) states no licence. Published here for transparency and research; check before reusing commercially. A refit on a CC0 copy of the lists (Kaggle `jeannicolasduval/world-athletics-all-time-rankings`) is planned.

## KestrelPredict-Marathon v1 (`kestrelpredict-marathon.json`)

- **Task:** marathon time from the last 16 weeks of logged running (needs 15 running days with distance and time).
- **How:** 15 training features (weekly volume, long runs, pace distribution, best Riegel-equivalent effort, volume trend) into 150 boosted trees. The range comes from held-out residuals by weekly volume.
- **Trained on:** BMClab long-distance running dataset, 2019 marathons with each runner's training logs (Figshare 16620238, CC BY 4.0).
- **How good:** 6.30% on 2,127 held-out races (Riegel from the best training run: 8.55%). 80% range coverage 78.9%.
- **Limits:** adults, and only runs logged on one social site. Training logs alone can't say much more than this about a marathon day, so the range is wide on purpose.
- **Weights licence:** CC BY 4.0. Credit the BMClab dataset (Figshare 16620238).

## Kestrel Curve v1 (`kestrel-curve.json`)

- **Task:** race time for 800 m and up, from any earlier results. 
- **How:** one speed-duration curve per runner with four numbers (critical speed, top speed, D′ and an endurance fade), each with an error, fitted to all their results at once. A small set encoder adjusts how much each result counts and goes quiet for runners far from the average. 7,094 weights. A longer race never comes out at a faster pace. The method is in [research/evidence-adds.md](../research/evidence-adds.md).
- **Trained on:** NRCD v2.0.0 collegiate results (Zenodo record 20578527, CC BY 4.0). None of the runners used for testing that we could match is in it.
- **How good:** 4.11% on the frozen NRCD test set (KestrelPredict-Lite on the same races: 4.39%, Riegel 5.76%). Boosted trees that also see how old each result is reach 4.06%, a tie. On 2,796 races of recreational runners, a group nothing was fitted on, 5.79%, against 6.35% for Riegel, 6.51% for those trees and 6.99% for Lite. That survey has no dates, and against trees fitted without them the lead is about half a point (0.47 on its open half). The 80% range held 78.5% and 81.2%. Neither test was untouched: earlier weights, which had learned from the wrong sex for 45% of the rows, had been scored on the first twice and on the second three times.
- **Limits:** not tested on high-school runners. With a single earlier result it is no better than Lite. Not for the marathon: there it was 7.46% off and 6.2% too fast on recreational runners, and the app does not ask it for one. It does not know about weather or altitude. A lone 800 m slower than about 6:08 can make the estimate jump. D′ and critical speed describe the curve that fits, not a laboratory test.
- **Weights licence:** CC BY 4.0. Credit NRCD (Zenodo 20578527).

## Kestrel Curve Marathon v1 (`kestrel-curve-marathon.json`)

- **Task:** default marathon prediction from up to 26 weeks of logged running (needs 15 running days in the last 16 weeks).
- **How:** the same kind of curve in a separate model, with the best training runs as one-sided clues and a small recurrent network over weekly load that adds one more term. With no log that term is zero. 13,659 weights.
- **Trained on:** BMClab long-distance running dataset, 2019 marathons with each runner's training logs (Figshare 16620238, CC BY 4.0). The logs were collected from a public social network by the dataset's authors.
- **How good:** 5.83% on 2,127 held-out races (5.85% over three seeds), against 6.30% for KestrelPredict-Marathon's trees. Trees given the same inputs reach 5.94%, a tie, so the gain comes from the inputs and not the shape. What the curve adds is an error on each number. It shares nothing with the race curve, and the two can disagree about a runner. 80% range coverage 80.6%, but only 76% when it was trained on races up to September and tested on October and November ones.
- **Limits:** adults who ran a World Marathon Major and posted their training.
- **Weights licence:** CC BY 4.0. Credit the BMClab dataset (Figshare 16620238).

## Kestrel Lift-1.0 (`kestrel-lift-1.0.json`)

Called Kestrel One until 1 January 2027. The old id, `kestrel/kestrel-one`, still works.

The default for every distance, from the sprints to the marathon. [What changed, how it was tested, and what did not help](../research/one/races/README.md) · [how it chooses between races and training](../research/one/V2.md)

- **Two answers.** `fit` is what the runner could run today with nothing going wrong, and the app leads with it. `sec` is the middle of the races they would actually run, and `lo` to `hi` holds 80% of those. About one race in four or five beats `fit`.
- **Reading results.** One curve per runner from 55 m to the marathon. Results that are old together are treated as wrong together, a start cost separates the sprints, and a runner can be better at one distance or on one surface than the curve allows. A small attention network (69,391 weights) decides how much each result counts. The calculation is in [src/racefit.js](../src/racefit.js).
- **How good, results only.** On 11,331 races by 1,865 college club runners it never saw: 3.73% error, 80% range held 82.1%. On the 10,827 both could answer, 3.77% against 3.81% for v2 (gain 0.04 points, 95% interval 0.01 to 0.07). Nearly all of the gain is in the sprints: 60-200 m 2.83% against 3.26%, 300-600 m 3.41% against 3.79%. From 800 m up it is a tie, and at 5K it is 0.05 points worse. On 2,796 results of recreational runners, 5.61% against 5.79% for the Kestrel Curve.
- **Limits.** College club runners are most of the evidence. High-school runners are untested, except for one. It has never seen a slow runner's sprint, so those rows are guesses and marked low confidence. Every setting was chosen on other runners, but the college test set was scored three times while the model was being finished.
- **Licence note.** NRCD v2.0.0 was marked CC BY 4.0 on Zenodo and in its own datasheet when it was downloaded on 29 December 2026. Later that day the Zenodo page was changed to CC BY-NC 4.0; the datasheet inside still says CC BY 4.0. Its test runners come from v2.1.0, which is used for scoring only.

The notes below are about the other parts, which are unchanged from v2.

- **Status** — Default. It picks or blends the Kestrel Curve, Curve Hover, its own head and a training-load model by distance and evidence; the ranges are provisional.
- **Inputs** — Prior results, dated runs or both. The head is two frozen encoders and three small adjustment networks (22,852 numeric entries in the file); Curve Hover's weights are added at load time.
- **Evaluation** — On 2,796 recreational survey results from 1,150 runners, Lift scored 5.31% and Curve 5.79%. These results are undated. Each target was hidden, other races were assigned an age of 90 days, and a separate group from the same survey was used for training. Across 2,594 collegiate races from 674 runners, the errors were 4.12% and 4.11% respectively. With training alone both Lift and Curve Marathon scored 5.89% on 2,127 marathons.
- **Limits** — These are retrospective comparisons. They include reused benchmarks and do not establish future performance. The training-only path extrapolates outside the marathon. Mixed histories have limited coverage of teenagers, women and track events. The intervals need separate calibration.
- **Attribution** — CC BY 4.0. The frozen encoders use [NRCD v2.0.0](https://doi.org/10.5281/zenodo.20578527) and [BMClab](https://doi.org/10.6084/m9.figshare.16620238). The adjustments use the design split of the Vickers and Vertosick (2016) recreational running survey and development runners from [GoldenCheetah OpenData](https://osf.io/6hfpz/) (CC0).

## Kestrel Soar-1.0 (`kestrel-soar-1.0.json`)

Not the default. Pick it in the Lab to use it in place of Kestrel Lift-1.0.

- **Task:** every distance from 55 m to the marathon, from races, training or both.
- **How:** one network of 223,568 weights with no attention, plus 69 numbers for the starting curve. It holds an estimate of the runner and corrects it three times against every race and workout. The calculation is in [src/filter.js](../src/filter.js). Weights are stored at half precision.
- **Trained on:** NRCD v2.0.0, BMClab, the Vickers and Vertosick survey and GoldenCheetah development runners. The licence note for NRCD under Kestrel Lift-1.0 applies here too.
- **How good:** 4.91% on 20,000 UK results scored once (Kestrel Lift-1.0 5.08%); 7.39% on 2,440 marathon-length training days (7.69%). The 80% range held 82% on both, and is too wide on another set of marathon logs (90%).
- **Good day:** with races alone the gap between a good and a typical day comes from the race curve, as in Kestrel Lift-1.0; about one result in five beats `fit`. It hands over to the network as the log reaches 15 recent running days.
- **Limits:** worse than Kestrel Lift-1.0 at 10 km on the UK results (4.76% against 4.47%), and on good days with heart rate but no splits (5.35% against 4.99% on a reused test). Slow marathons come out too fast from training alone. The UK file states no licence, so it was used only for scoring.

## Curve Hover v1 (`curve-hover.json`)

- **Task:** race time from whatever a runner has: one race, a few runs, or a watch log with heart rate. Try it in the Lab. It can be picked as an account's race model (watch runs are read for adults only), and Kestrel Lift-1.0 uses it.
- **How:** races only go to the Kestrel Curve, unchanged. With runs the answer is half way between one curve fitted to every race and run together and one of four sets of boosted trees, chosen by whether there is a race and whether there is heart rate. With a race and one or two runs it moves from the first to the second in steps, so one jog cannot make the estimate jump. It says how hard each source pulled on the answer.
- **Trained on:** GoldenCheetah OpenData (OSF 6hfpz, CC0), 1,452 race-like runs from 435 runners, with the curve's shape taken from the Kestrel Curve (NRCD v2.0.0, CC BY 4.0). No Kestrel athlete's data was used.
- **How good:** on 881 race-like runs of 279 unseen runners, scored once: 6.28% from past races, 4.53% with the whole log added, 4.92% from the log alone, 8.28% from one run with heart rate. A router with a separate model for each set of inputs does about as well (4.74%, 5.07% and 8.02% on the last three). Part of the gain from the log comes from how the test races were picked: on 1,205 runs picked without looking at the runs before them it is 7.02% to 6.31%, 0.7 points and not 1.75. Heart rate helps with one to three runs and no race, and adds about nothing after that.
- **Limits:** nearly all men. Races were inferred from pace, not labelled. Not tested with runs under 5 km, on a track or in cross country, and with too few teenagers (13 by their stated birth year) to say how it does for them. On the 21 marathons in the test the log made it worse (4.76% to 5.87%). The 80% range held 76% to 85% on the main test and 65% to 81% on the second one. It takes a runner for 35 when no age is given, and the Lab's own-log button does not send one. A bike ride saved as a run can fool it. It does not take weight or height.
- **Weights licence:** CC BY 4.0. Credit GoldenCheetah OpenData and NRCD (Zenodo 20578527).

## Windhover v2 (`windhover.json`)

- **Task:** decides whether a chat message is a plain lookup that a card of the runner's own numbers answers, or needs the coach. Runs only for people who turn on Quick cards.
- **How:** two parts. A sparse linear model over words and letters picks the card. A small network can then only rule cards out, phrase by phrase, so once it has ruled every card out, no added words make a card answer. In the app a further rule (`src/train/lookup.js`) lets a card stand in for the coach only when every word of the message is one people use to look things up. 0.38 million 8-bit weights, about 2 ms, no network call.
- **Trained on:** messages written by Claude for this router only, plus human questions as hand-offs: CLINC150 (CC BY 3.0), HWU64 (CC BY 4.0) and OpenAssistant oasst1 (Apache-2.0). **No Kestrel user's message was used.** The rule that no commercial model's output goes into the coach model's training data still stands and is not affected.
- **How good:** on 550 sealed test messages it answered 53% of the 379 lookups, with 1 wrong of 203 answered, and no card took the coach's place for any of the 171 messages that needed the coach. Its threshold was set on a separate calibration set (11 wrong of 377) so that, at 95% confidence, at most 5% of its answers are wrong on messages like those. A card that scores just under the threshold shows while the coach writes, with no such promise. With the app's rule on top it answers fewer: 81% of plainly worded lookups and 19% of ones full of small talk, on open sets. Of 520 messages that mix bad news with a lookup, the router alone answered 23 with a card, and the app none.
- **Limits:** all its lookups, in training and in tests, are synthetic. The numbers say nothing about how real runners write until that is measured with people who agree to it. It sends about half of the plain lookups to the coach, some of them very plain ("what's my easy pace"). English only.
- **Weights licence:** CC BY 4.0. Credit CLINC150, HWU64 and OpenAssistant.

## Daniels VDOT (`vdot.json`)

- **Task:** race time from the nearest PR, 1500 m and up: Daniels and Gilbert's oxygen-cost and %VO2max curves.
- **Source:** Daniels, J. T. & Gilbert, R. (1979), *Oxygen Power*. Checked against Daniels' published table (VDOT 50) to 0.03%. The range (log-SD 0.035) is a rough default.
- **Licence:** CC0. Published equations.

## Tanda marathon (`tanda-2011.json`)

- **Task:** marathon from weekly distance and mean training pace over 8 weeks. Answers only for 2:47-3:36.
- **Source:** Tanda, G. (2011), J. Hum. Sport Exerc. 6(3):511-520 (22 runners, standard error about 4 min); re-tested on Strava data by Tanda (2022), RMSE 5.4 min.
- **Licence:** CC0. A formula.

## Van Cortlandt flat factor (`vc-flat-factor.json`)

- **Task:** the `vc` course purpose: a flat time times 1.055.
- **Source:** coaches' rule of thumb, not fitted. The baseline for a fitted Van Cortlandt model (see `scripts/fit-course.mjs` and [docs/model-research.md](../docs/model-research.md)).
- **Licence:** CC0.

## Riegel (`riegel.json`)

- **Task:** any race time, from the nearest PR: `t2 = t1 × (d2/d1)^1.06`.
- **Source:** Riegel, P. S. (1981), *Athletic records and human endurance*, American Scientist 69(3). The range (log-SD 0.04, wider the further you extrapolate) is a rough default, not fitted.
- **Licence:** CC0. It's a formula.
