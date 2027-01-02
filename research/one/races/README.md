# Kestrel Lift-1.0: one curve from the sprints to the marathon

**Why.** A runner could be told a time several seconds slower than one they had just run. Two things were behind it. The app showed the middle of the races they might run, not what they could run, and every race carries a slowdown that is never negative. And nothing under 400 m counted as evidence at all.

## What changed

1. **Two answers.** `fit` (nothing goes wrong) leads and the typical race sits beside it. On 3,176 test races that turned out to be PRs, `fit` was 2.2% off and the typical race 3.5%. Those races were picked by their outcome, so this shows which number means what, not that one is better.
2. **Shared drift.** Old results are wrong together, not separately.
3. **A start.** ln t = ln(T(d) + t0), which lets one curve cover 60 m and the marathon.
4. **Strengths.** Runner-specific, smooth over distance, and separate for grass, road and steeple.
5. **Attention** over the results in place of averages over them.

Then, without training, chosen on development runners and the design half of the Vickers survey:

- `reach` 1 and `slower`: runners slower than the training data. Before this a 30:00 5K read as 21:32, and a 40:00 5K as a 9.3 s 100 m.
- `best` 0.2: a PR with no other races behind it was already a good day. Without this, PR-only histories came out 1% too fast.
- `trust` 42 days, `grace` 0.5%: the curve never sits slower than a race from the last six weeks.
- `room` 1.5%: with one PR to go on, the curve is at most 1.5% faster than it, and each further result loosens that. Development runners shown a single PR had been told a time 0.8% too fast; now 0.1%.

## Results (runners never trained on)

| Races | n | Kestrel Lift-1.0 | The version before, as the app ran it | Riegel |
|---|---|---|---|---|
| 60-200 m | 689 | 2.83% | 3.26% | 7.00% |
| 300-600 m | 396 | 3.41% | 3.79% | 8.65% |
| 800-1000 m | 912 | 3.51% | 3.51% | 7.22% |
| Mile | 1,648 | 2.87% | 2.86% | 5.04% |
| 3K | 511 | 2.58% | 2.56% | 4.02% |
| 5K | 2,923 | 4.30% | 4.26% | 5.46% |
| 8K and up | 3,748 | 4.18% | 4.22% | 5.13% |

The test set was scored three times: the trained network, the same with the rules for slow runners, and the final code. The first scored 3.73%; the rules that help slower runners cost 0.04 points here.

## What did not help

- Fine-tuning on one runner's own races: no gain on that runner's later races, and slightly worse for everyone else.
- Made-up runners who improve fast for half a year (`synth.py`): no gain, alone or together with the above.
- Training on PR-only histories: fixed them, but cost 0.06 points on full ones. Telling the model which results are PRs did it for free.
- A longer or wider network.

## Run it

```sh
python3 data.py <data>            # needs both NRCD releases, see research/curve/data_nrcd.py
python3 train.py <data> base --enc -64 && python3 export.py <data> <tag>
python3 rows.py <data> test && node shipped.mjs <data>/v3 test
node app.mjs <data>/v3 test <tag> && python3 final.py <data> test <tag>
node parity.mjs <data>/v3 dev <tag>     # the app's code against PyTorch
```
