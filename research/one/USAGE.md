# Using Kestrel Lift-1.0

[Try Kestrel Lift-1.0 in Lab](https://kestrel.jakecapmeil.workers.dev/lab/#/m/kestrel%2Fkestrel-lift-1.0/try) or [download the weights](../../models/kestrel-lift-1.0.json). Start with a prior race, or choose your own Kestrel log after signing in. The selected event sets the surface and highlights one estimate. Every row uses the same fit on that surface.

The [model card](../../models/README.md) reports the comparisons and dataset credits. A training-only forecast has been evaluated only at the marathon. All intervals are provisional.

## Make a forecast

Use the Lab trial without a key or send a POST to `/api/v1/predict` with your Kestrel API key as a bearer token. For example, a runner who has a recent road 5K and an earlier training run can ask for a marathon estimate.

```json
{
  "model": "kestrel/kestrel-lift-1.0",
  "event": "marathon",
  "today": "2026-12-01",
  "prs": [{"event":"road5k", "time":"20:00", "date":"2026-11-15"}],
  "runs": [{"date":"2026-11-09", "miles":5, "minutes":42}]
}
```

Use event keys from `oneEvents` in `/api/config`. Every event from 55 m to the marathon can be a prior result or the target, steeplechases included. Sprints and steeplechases need at least one prior race. Up to 30 results and 500 runs are read. Dated performances must precede the forecast date. Results expire after 730 days and undated results count as one year old. Runs on recorded race days are excluded. For a signed-in runner, `"my_log": true` replaces supplied history with their own log as of today.

`prediction` gives `sec` (a typical race), `lo` and `hi` (an 80% range) and, when there are races, `fit` (a race where nothing goes wrong). Each `curve.line` row gives metres and then the same numbers in that order. If sex is unspecified, the model fits both priors, reports the geometric mean time and takes the outer interval endpoints. This case has no single set of fitted coordinates to display.

## How the fit works

With races, [the race curve](races/README.md) answers at every distance, blended with training as [V2.md](V2.md) describes. The steps below are the load curve and its adjustment, which carry forecasts from training and the longer road races.

1. [Kestrel Curve](../../src/curve.js) fits dated results with a set encoder and a prior over four coordinates. The coordinates describe critical speed, speed reserve, distance reserve and endurance fade.
2. Curve Marathon combines daily runs, up to three strong efforts per distance band and a 32-unit GRU over 26 weeks. It needs 15 days of at least 1 km in the past 112 days and a usable effort in the 3–45 km bands. With no prior race, this fit supplies all four coordinates and preserves the production marathon time.
3. With races available, [the adjustment](../../src/one.js) reads ten race features and sixteen training features. These include race residuals, effort relative to a fixed speed reference, recent load, longer runs and disagreement between the two encoders. Training features scale with the number of distinct running days in the last 90 days, saturating at 12. The reference effort score measures speed relative to duration. It does not measure perceived exertion.
4. Three 26 → 24 → 2 tanh networks vote on a common update. Average their outputs and scale by the larger of the road race fraction and training support. The maximum shifts are 0.12 in log critical speed and 1.6 in the fade coordinate. A track-only runner with no training gets zero adjustment. Road histories can receive an adjustment even without runs.
5. Solve the same distance equation for every event. A fixed multiplier per surface maps the curve to race-day time. The original fit supplies relative interval widths. The target distance enters the solver only after the runner has been fitted.

The Workbench hides the target PR and tests the remaining results alone. The forecast endpoint can use earlier races at the requested distance. A historical evaluation must leave out the target and all later observations.

## Run locally

Use a current Node.js release with JSON import attributes. From the repository root, run

```sh
echo '{"races":[{"m":5000,"sec":1200,"surf":"road","days":16}]}' | node research/one/predict.mjs
node research/one/check.mjs
node scripts/check-one.mjs
```

The local command accepts metres, seconds and integer days before the forecast. The API uses calendar dates, miles and minutes for training runs.

## Train new adjustments

Use a separate checkout and an external data directory. The export step replaces the packaged weights. The training scripts require NumPy and PyTorch. No athlete records are bundled.

Supply `pilot.jsonl` and `design.jsonl` with one target race per line. Each row needs an anonymous athlete `id`, `group` matching the filename stem, a `fold` from 0 to 3 shared by all targets for that athlete, `male` equal to 0 or 1, target `m`, `sec`, `surf`, days since the last race in `gap`, a nonempty array of earlier `races` and an array of `runs`. History items use the units in the local example. Runs may include `best` with split metres and seconds. Keep the groups disjoint, populate every pilot fold and exclude the target and later data before extraction.

```sh
node research/one/extract.mjs "$D" pilot design
python3 -B research/one/train.py "$D" --masked
node research/one/export.mjs "$D"
```

Set `D` to your data directory first. The trainer uses four athlete folds, three seeds and masked versions of the same histories. It minimizes a smoothed absolute log-time loss with a penalty on the adjustment. The final networks fit all development folds. Use separate athletes for a final evaluation. Change the exported name, credits and licence to reflect your data before sharing a retrained model.
