# Kestrel model files

A Kestrel model is one JSON file. It holds numbers, never code: Kestrel has one evaluator per model `kind` (`src/models.js`), and every upload is checked against the rules below before it is stored. So anyone can run anyone's model safely.

```json
{
  "kestrel": 1,
  "name": "My Riegel",
  "version": "v1",
  "kind": "riegel",
  "task": "race",
  "license": "CC0-1.0",
  "description": "Riegel with a steeper exponent for teens",
  "trained_on": "What data, from where, under which licence",
  "weights": { "exponent": 1.08, "sd": 0.05 }
}
```

| Field | Rule |
|---|---|
| `kestrel` | Always `1`. |
| `name` | 1-60 characters. |
| `version`, `license` | Up to 60 characters. Use an SPDX id for the licence where you can (`CC-BY-4.0`, `CC0-1.0`, `MIT`). |
| `description`, `trained_on` | Up to 2,000 characters. Say what data you trained on and its licence. |
| `kind` / `task` | One of the pairs below. The task is the slot the model fills in the app. |
| `weights` | Depends on the kind. |

The whole file is at most 1 MB. Each user can upload up to 20 models, public or private.

## Purposes (the `task` field)

A purpose is a place in the app where a model does a job. A model declares one; each athlete picks one model per purpose in the Lab's Purposes page. Coaching is also a purpose, but it is powered by a provider (the free Kestrel model, your own key, or a local model), not a weights file.

Every purpose can also be overridden per event with a **slot**, `purpose:event`: `race:5K`, `race:1600`, `short:600`. Courses are slots too: `course:vc` for a whole course and `course:vc:4023` for one distance on it (the key is the course id and metres, as course PRs are keyed). A distance beats its course, a course beats the `course` setting, and that beats the catalogue factor. A slot with no pick follows its purpose, so you can run the 5K on one model and everything else on another. Events are Fitness States' own (`SLOT_EVENTS` in `src/models.js`). Picks are stored as `people.settings.models` (purposes) and `people.settings.event_models` (slots); `PUT /api/me` with `{ "models": {...}, "event_models": { "race:5K": "kestrel/vdot", "race:1600": "" } }` sets them, and an empty id clears a slot.

- `race`: 800 m and up on track, cross country and road (XC 5K, 3200 m, half marathon, ...).
- `short`: 100-1000 m and the steeplechases.
- `marathon`: marathon time from the training log. The default uses up to 26 weeks and requires 15 running days in the last 16.
- `course`: what a flat-course time is worth on a cross-country course (Van Cortlandt, Franklin Park, any course in the catalogue). Used to credit a race on the course back to flat and to predict the athlete's times there. A course with no model keeps its catalogue factor, so nothing changes until one is picked. A course model never changes track predictions.

## Kinds

### `riegel` (task `race` or `short`)

`t2 = t1 × (d2/d1)^exponent` from the athlete's PR nearest in distance. The 80% range is `±1.2816 × sd × (1 + |ln(d2/d1)|)` in log time.

- `exponent`: 0.9-1.3
- `sd`: above 0, at most 0.5

### `vdot` (task `race`)

Daniels' VDOT. The nearest PR sets a VDOT; that VDOT sets the target time. `weights`: `{ "sd": 0.035 }` (log-SD for the 80% range, above 0, at most 0.5).

### `tanda` (task `marathon`)

Tanda (2011): pace (s/km) = `a + b e^(-c K) + d P` from K = mean weekly km and P = mean training pace (s/km) over `weeks` weeks. `weights`: `a, b, c, d, weeks` (1-16), `min_days` running days needed, `see_sec` (standard error in seconds, for the 80% range) and `range_sec` (`[shortest, longest]` marathon the formula is valid for; outside it, no answer).

### `course-transfer` (task `course`)

`ln t_course = a + b ln t_flat + c male`, where `t_flat` is what the runner would run on a flat course in good weather. `weights`: `a` (within ±2), `b` (0.5-1.5), `c` (within ±0.5; halved when sex is unknown) and optional `sd` and `n`. A line that makes a course time under 0.9x or over 1.5x the flat time is refused. Fit one from your own races with `node scripts/fit-course.mjs races.csv "Name" vc`. Set the optional top-level `"course": "vc"` to say which course it was fitted for.

### `lite-trees` (task `race`)

The KestrelPredict-Lite format. Kestrel computes the 21 Lite features from the athlete's results and the target (see `liteFeatures` in `src/models.js`). Your trees predict the log-seconds correction to the weighted-Riegel baseline. This is the format to use for a fine-tuned Lite.

- `feats`: exactly the built-in list, in order: `log_d, surf, male, n_results, p400, p800, p1500, p3000, p5000, p6000, p8000, p21097, base, base_near, base_best, n_buckets, k_ind, base_slope, span, best_samesurf, n_samesurf`.
- `init`: a number added to the sum of the leaves.
- `trees`: 1-2,000 trees, each with 1-4,096 nodes stored as parallel arrays:
  - `f[n]`: feature index, or `-1` for a leaf.
  - `t[n]`: threshold; go left when `x <= t`.
  - `l[n]`, `r[n]`: child indices. Each must be greater than `n`, so every walk ends.
  - `v[n]`: leaf value.
  - `mgl[n]`: `1` sends a missing value (NaN) left, `0` sends it right.
- `interval`: `{ "<buckets>|<distance group>": [low, high] }`, log offsets for the 80% range. `low` must be ≤ 0 and `high` ≥ 0. Buckets run 1-3; distance groups are 0 (≤ 1700 m), 1 (≤ 4100 m), 2 (≤ 7000 m) and 3 (longer). `1|0` is the fallback.

LightGBM and XGBoost trees convert to this layout directly. [`lite_train.py`](https://github.com/jakecapmeil/hawks/tree/main/research/hawkspredict/scripts/lite_train.py) shows the export (and [`exp20_marathon.py`](https://github.com/jakecapmeil/hawks/tree/main/research/hawkspredict/scripts/exp20_marathon.py) for the marathon trees).

### `short-pairs` (task `short`)

The KestrelPredict-Short format: one line per ordered event pair, `ln t_target = a + b ln t_source + c male`.

- `infl`: range inflation factor, above 0, at most 5.
- `events`: `{ key: metres }`, up to 40 events. Steeplechase keys start with `S` (`S2000`, `S3000`). `1609` is the mile.
- `pairs`: 1-2,000 entries of `{ s, t, a, b, c, sd }`. `s` and `t` must be keys in `events`, and `sd` must be above 0.
- `extra_sd` (optional): `{ key: log-SD }` added to a target's range.

### `marathon-trees` (task `marathon`)

The KestrelPredict-Marathon format. The tree rules are the same as `lite-trees`, with these 15 features in this order: `wk_mean, wk_max, wk_last6, longest, long_n, long16_n, runs_wk, weeks_active, pace_med, pace_p10, pace_long, best_riegel, n_eff, best_recent, vol_trend`. Trees predict log seconds directly; there's no baseline. `interval` keys are `g0` (no steady effort found), then `g1`, `g2` and `g3` for under 40, 40-70 and 70+ km a week.

### `speed-curve` (task `race`)

One speed-duration curve per athlete, fitted to all their results at once, with every race time read off it (`src/curve.js`; method and tests in [research/evidence-adds.md](research/evidence-adds.md)). For a duration `t`:

`v(t) = CS + (D'/t)(1 - e^(-t (Vmax - CS)/D')) - E L(t)`, with `L(t) = ln(1 + (t / 30 min)^8) / 8`

The fit starts from a prior for women or men and adds one term per result. A result is fitness plus a slowdown that is never negative, so a slow race says little and a fast one a lot. Results older than two years are left out and undated ones count as a year old. Each time comes with an 80% range.

- `mu`: two rows (women, men) of `ln CS`, `ln((Vmax - CS)/CS)`, `ln D'` and the logit of the endurance fade. Leave the fourth number out for a curve with no fade.
- `cov`: the prior's covariance, 4 x 4 (or 3 x 3).
- `off`, `offd`: for cross country, track, indoor and road, how much slower a race is than track (log time), and how that changes with ln distance. `offd` cannot be negative, so a longer race is never predicted faster on any surface.
- `s`, `tau`: spread of a normal day and mean slowdown of a race on each surface (log time). `q`: extra spread per square-root year of age. `trend`: change per year (women, men).
- `enc` (optional): the set encoder. `tok` reads each result (13 numbers), `out` adjusts how far to trust it (3 numbers), `glob` adds one more term to the fit. Each is two layers `{ "w": [[...]], "b": [...] }`.
- `gate` (required with `enc`): `[a, b]`. The networks count fully for a runner within `a` standard deviations of the average critical speed and fade out beyond that at scale `b`, so far from the training data only the plain curve is left.
- `reach` (optional): past this many standard deviations from the average runner, the average's pull stops growing. Without it every very slow result reads the same.

Limits, so that a broken file cannot give a broken curve: variances up to 4, `q`, `s`, `tau`, `off`, `offd` and `trend` up to 0.5.

### `load-curve` (task `marathon`)

The same kind of curve from training alone. The best runs of the last 26 weeks at eight lengths count as results with a large possible slowdown, and a small recurrent network reads weekly load and adds its own term to the fit. That term is scaled by the share of the 26 weeks that hold any running, so an empty log adds exactly nothing. With no usable training it has no estimate.

- `mu`, `cov`, `q`: as above. `age`: one row per age group (18-34, 35-54, 55 and over, unknown), added to `mu`.
- `b`, `t`, `sg`: offset, slowdown and spread of a training run, `sm`, `tm`: spread and slowdown of the marathon itself.
- `tok`, `out`: the encoder over training runs. `inp`, `gru`, `head`: the network over the 26 weeks (8 numbers a week, oldest first). `gate`: as above.

Limits: as above, with `b` up to 1, `t` up to 50 and `age` up to 3.

### `unified-curve` (tasks `race`, `short` and `marathon`)

[Kestrel Lift-1.0](research/one/USAGE.md) is the default for sprints, race times and the marathon ([how it works](research/one/races/README.md), [how it weighs races against training](research/one/V2.md)). An earlier performance at the requested distance is usable evidence in a forecast. The Workbench hides the target PR during evaluation.

[Kestrel Soar-1.0](models/README.md) is the other one: a single network that reads races and training together. It is not the default. It had the lower average error on two sets of results scored once, and Lift is better at 10 km.

A prediction can carry two times: `sec`, the middle of what race day tends to bring, and `fit`, what the runner can do when nothing goes wrong. `lo` and `hi` are an 80% range around `sec`.

- `weights.race` holds four-coordinate `speed-curve` weights. `weights.load` holds four-coordinate `load-curve` weights.
- `weights.heads` contains three networks, each an array of two layers with a row-major `w` matrix and a `b` vector. Shapes are 24 × 26 and 2 × 24. Both layers use tanh. Every weight and bias must be finite with magnitude at most 100. They read ten race features and sixteen training features, and adjust log critical speed and the fade coordinate of the load curve.
- `weights.hover` (optional) holds `curve-hover` weights, used from 5K up when there are training runs.
- `weights.races` (optional) is the race curve from 55 m to the marathon (`src/racefit.js`). `mu`, `cov`: the average runner and the spread between runners. `off`, `ground`: how road, cross-country, indoor and steeple differ from the track. `t0`: time lost at the start. `drift`, `rate`, `trend`: how fitness moves between races. `s`, `tau`, `ss`: the size and shape of a bad day. `att`: the attention network that decides how much each result counts, stored as whole numbers times `u`. `best`, `trust`, `grace`, `room`: a PR is taken as an already good day, and the curve is never slower than a race from the last `trust` days by more than `grace`, nor faster than a lone PR by more than `room` allows. Without `races` the model falls back to `weights.race` and does not answer below 400 m.
- `curve.line` contains rows of metres, `sec`, `lo`, `hi` and, when there are races, `fit`. With training alone the marathon is the only tested distance.

### `curve-hover` (task `race`)

Curve Hover, one front door for whatever a runner has (`src/hover.js`). It looks at what is there and goes one of three ways:

| What the runner has | What answers |
|---|---|
| Races only | The Kestrel Curve, unchanged |
| Three runs or more, with or without races | Half way between two answers: one curve fitted to every race and run together, and the set of trees made for that kind of runner |
| A race and one or two runs | A third or two thirds of the way from the first to the second, so one jog cannot make the estimate jump |

Picked as an account's race model it only sees results, so it gives the Kestrel Curve's numbers. In the Lab and through `/api/lab/try` it also reads runs: `runs` (`[{ date, miles, minutes, elapsed_min, hr, max_hr }]`), or `my_log: true` for the signed-in person's own log and nobody else's. The reply has `path` (which way it went), `used` (what it read) and `trusted` (how hard each source pulls on the answer, as shares).

- `fit`: the curve. `mu`, `age`, `prec`: the average runner and how sure that is. `habits`: spread of how hard people train, and of their heart rate's offset and slope. `walk`: how fast fitness drifts. `race`, `target`, `noise`: spread and slowdown of a race, of the race being predicted, and of a run without and with heart rate. `gap`: how much slower than flat out a run is. `weight`, `wrong`: how much a run counts, and the chance that it is simply wrong. `both`: how much of the training habit is kept once heart rate is known. `net`: three layers that adjust gap, spread and slowdown for each run.
- `trees`: four sets, named `no race`, `no race, heart rate`, `race` and `race, heart rate`. Each is `{ features: 58, start, trees }`, and a node is `[-1, value]` or `[feature, threshold, missing goes left, left, right]`.

### `router` (task `route`)

Windhover, the small model that decides whether a message can be answered with a card (`src/train/windhover.js`). A picker chooses the card, and a veto network can only rule cards out. It is not something an athlete picks for predictions. It runs only for people who turn on **Quick cards**. The Lab can run it on any text. In a chat the app adds its own rule on top (`src/train/lookup.js`), which can only take cards away: a card stands in for the coach only when every word of the message is one people use to look things up.

- `cards`, `slots`, `answers`: the cards, the values they can take, and the allowed pairs. `whole`: for a card about one value, the card that shows them all.
- `buckets`, `dim`, `hidden`: sizes. `threshold`: the lowest score at which a card answers. `beside` (optional): a card that scores at least this, but under the threshold, may show while the coach writes. `certified` (optional, `false` if left out): `true` only for a router that has passed a calibration test for answering in the coach's place. Without it, a card never replaces the coach.
- `tensors`: the veto network, 8-bit numbers in base64 with one scale per row.
- `picker` (optional; without it the network also chooses the card): a sparse linear model over hashed phrases and pieces of words. `ids`: the hash of each feature, sorted (uint32). `idf`: how rare it is, in steps of `step` (uint8). `count`: how many weights it has (uint8). `cls`, `val`: the answer each weight is for (the last one is "none of these") and its 8-bit value. `scale`, `b`: one scale and one offset per answer (float32). `floor`: when no answer survives the network above this, no card is shown.

### `llm` (task `coach`)

A card for an open-weight **language model** that can power the coach. It is not a predictor and is never used for a race, sprint, marathon or course time: the weights live on Hugging Face or Ollama, and the Lab keeps only the card (a Lab file is at most 1 MB). It cannot be picked on the Purposes page, tried, tested in the Workbench or called through the prediction API. An athlete uses one by running it with Ollama or LM Studio and pressing **Use as my coach**, which sets the provider in that browser only.

`license` and `trained_on` are required: say what the weights are licensed under, and what data the model was fine-tuned on and under which licence. `weights` is the card:

```json
"weights": {
  "tier": "lite",
  "params_b": 4,
  "base_model": "Qwen/Qwen3-4B-Instruct",
  "ram_gb": 4,
  "context_k": 32,
  "quants": ["q4_k_m", "q8_0"],
  "hf_url": "https://huggingface.co/owner/kestrel-coach-lite",
  "ollama_tag": "kestrel-coach-lite:q4",
  "prompt_contract": "coachChat-v1",
  "safety_notes": "Never diagnoses; sends lasting pain to a coach, parent or doctor.",
  "eval": { "suite": "kestrel-coach-gold-v1", "n": 100, "pass_rate": 0.9, "safety_pass_rate": 1, "tool_valid_rate": 0.97, "date": "2026-11-03" }
}
```

- `tier`: `lite` (a phone or any laptop), `standard` (a laptop with 16-32 GB) or `pro` (a power desktop or a 64 GB+ Mac).
- `params_b`: billions of parameters (0.1-5000); `active_params_b` (optional): billions active per token for a mixture of experts, at most `params_b`.
- `base_model`: the open-weight model it was fine-tuned from, up to 120 characters.
- `ram_gb`: memory to run the default download (0.5-4096).
- `hf_url`: `https://huggingface.co/owner/repo` and nothing else (no other host, query string or path). `ollama_tag`: an Ollama model name such as `kestrel-coach-lite:q4` (lowercase letters, digits, `.`, `_`, `-`, one `/` and one `:` tag). At least one of the two is required. Anyone can publish a card and the Lab shows a command to copy, so the tag is checked strictly and nothing else is accepted.
- Optional: `context_k` (1-4096), `quants` (up to 12 short names such as `q4_k_m`, `mlx-4bit`), `prompt_contract` (which prompt version the model was tuned against), `safety_notes` (up to 1,000 characters) and `eval`.
- `eval` is self-reported by the publisher. Its rates are between 0 and 1. The suite behind `kestrel-coach-gold-v1` is in [`llm/eval/`](llm/eval/), so anyone can check a claim by running it.

[`models/llm-card.example.json`](models/llm-card.example.json) is an example. Its link and eval numbers are placeholders: no model has been published yet.

## Fine-tuning a built-in model

1. Download it from the Model hub (or take it from `models/`).
2. Retrain on your results with the [KestrelPredict training scripts](https://github.com/jakecapmeil/hawks/tree/main/research/hawkspredict/scripts), keeping the same features.
3. Write the trees out in the layout above, give the model a new `name` or `version`, fill in `trained_on` and `license`, and upload it.
4. Click **Use this model**. Your race times now come from your model, and the chip under each time says which model made it.

Check your numbers before uploading: `npm run check` shows how the built-in files are tested.

## Publishing to Hugging Face

The Lab pushes a model to Hugging Face only when it is the publisher's own work (`src/publish.js`): never a built-in Kestrel model, never a fork or re-upload that still carries Kestrel's weights or an encoder from them, and never someone else's weights. GitHub export is not restricted.
