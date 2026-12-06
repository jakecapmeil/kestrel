# Candidate model files

Edited versions of the built-ins from the [weight-editing study](../../docs/weight-edits.md) that have not shipped. The app does not load them. Each one passes `validateModel`, so it can be uploaded in the Model hub as it is.

| File | Change from the built-in | Held-out result | Why it didn't ship |
|---|---|---|---|
| `riegel-school.json` | Riegel's `exponent` 1.06 → 1.153, `sd` 0.04 → 0.0353 (a new slug, so it would sit beside `riegel`) | Against classic Riegel: Ontario 5.51% → 3.63%, NRCD 4.04% → 3.58% MAE. Worse at 5K, much worse past it | KestrelPredict-Lite, the default, is still more accurate at 800-3200 m (3.11% against 3.44% on the same held-out races). A built-in called "school fit" would invite coaches to pick it over the better model. |
| `vdot.json` | `sd` 0.035 → 0.0422 (range only; same slug, so it would replace `vdot.json`) | 80% coverage: Ontario 70% → 78%, NRCD 78% → 84% | A trade-off: better for teens, slightly too wide for college runners. |

The study's one shipped edit is KestrelPredict-Short v1.2 (`models/kestrelpredict-short.json`, December 2026). There is no Lite candidate: no edit beat the shipped trees on data they had not seen.
