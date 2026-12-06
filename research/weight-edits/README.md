# Weight-editing study

The code behind [docs/weight-edits.md](../../docs/weight-edits.md). It looks for defects in the built-in models' weights and edits them directly, by the rules of [vla-weight-editing](https://github.com/jakecapmeil/vla-weight-editing). Its `--write` runs write the shipped Short (`models/kestrelpredict-short.json`, so a rerun writes over the built-in) and the candidates in `models/candidates/`. `baseline/` keeps Short v1.1, the file the Short edit starts from.

The scripts need Python 3 with numpy and pandas, plus Node (for `src/models.js`). Keep the data outside the repo; with the tables the scripts build it comes to about 100 MB.

```bash
D=~/kestrel-weight-data && mkdir -p $D
curl -L -o $D/nrcd.zip "https://zenodo.org/records/22077479/files/National-Running-Club-Database/national_running_club_database_public_dataset-v2.1.0.zip?download=1"
curl -L -o $D/ontario.csv "https://data.mendeley.com/public-files/datasets/7rxh2z7vrc/files/2bddbbe4-4b44-41d9-b35d-534653d1cf95/file_downloaded"
```

```bash
python3 -I research/weight-edits/data.py ~/kestrel-weight-data
```

```bash
python3 -I research/weight-edits/lite.py ~/kestrel-weight-data
```

```bash
python3 -I research/weight-edits/formulas.py ~/kestrel-weight-data --write
```

```bash
python3 -I research/weight-edits/short.py ~/kestrel-weight-data --write
```

| File | What it does |
|---|---|
| `data.py` | Checks both downloads' sha256, rebuilds the NRCD results and Lite rows the way hawks `prep4.py` and `build_lite.py` did, and sets the frozen splits. It also ingests the Ontario finalists as hawks `exp14_ingest.py` did (names are never read) and builds nearest-PR rows. |
| `common.py` | Numpy copies of the Lite, Riegel and VDOT evaluators, the Lite features, and the metrics. |
| `run_model.mjs` | Runs any model file, or built-in slug, through `src/models.js` `predictEvent`. |
| `lite.py` | Lite: parity with the app, the published test score, slice and leaf scans, the two edits tried, the planted-fault control, and the input-labelling check. |
| `formulas.py` | Riegel and VDOT: closed-form fit, held-out scores with a wrong-way control, the long-distance check, and the fitted Riegel against KestrelPredict-Lite. `--write` saves both candidates. |
| `short.py` | Short: the teen offsets per target, the intercept edit, the holdout and control, and college retention. `--write` saves `models/kestrelpredict-short.json` (v1.2) from `baseline/kestrelpredict-short-v1.1.json`. |

The rules: no gradients, optimisers or finite-difference search. Every fit is a closed-form estimate on the development split. Every edit is confirmed on data the fit never saw, against the unedited file and a wrong-way control.
