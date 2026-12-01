-- A personal plan layered on the team plan, for one athlete only (never their teammates). Run before deploying code
-- that reads it (npm run migrate:remote). Undo: migrations_AI/0015_personal_plan.down.sql (see migrations_AI/README.md).
--
-- How a day is planned, first match wins:
--   athlete_plan_days (and the older plan_changes) -> athlete_plan_weeks (the team template's week, its miles fitted to
--   target_miles) -> the team plan's level -> the athlete's own or Kestrel's built-in plan.

-- One athlete's week. The days come from the template's week (race / taper / normal column by week_type), meets the
-- athlete races, the quality days and long run asked for, and the rest of target_miles spread over the easy days.
CREATE TABLE IF NOT EXISTS athlete_plan_weeks (
  athlete_id   TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  week_of      TEXT NOT NULL,             -- Monday, YYYY-MM-DD
  target_miles REAL NOT NULL,
  week_type    TEXT NOT NULL CHECK (week_type IN ('build', 'cutback', 'race', 'taper', 'base')),
  phase_id     TEXT,
  long_run_mi  REAL,
  quality      TEXT,                      -- JSON [{ weekday, session }] or NULL (keep the template's workout days)
  notes        TEXT DEFAULT '',
  created_by   TEXT NOT NULL DEFAULT '',
  reason       TEXT DEFAULT '',
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (athlete_id, week_of)
);

-- One athlete's day. source: 'week' (a day given with set_plan_week), 'kai' or 'hawky' (a change from the coach),
-- 'athlete' (kept the plan over a readiness change). The latest uncleared row for a date wins.
CREATE TABLE IF NOT EXISTS athlete_plan_days (
  id         TEXT PRIMARY KEY,
  athlete_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  type       TEXT NOT NULL,
  miles      REAL,
  session    TEXT,                        -- JSON { name, reps: [...], warmup_mi, cooldown_mi, library_id } or NULL
  notes      TEXT DEFAULT '',
  reason     TEXT DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'kai',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  cleared    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_athlete_plan_days ON athlete_plan_days(athlete_id, date);

-- Training phases (a season's blocks). Weeks are Mondays; end_week is the last Monday in the phase.
CREATE TABLE IF NOT EXISTS athlete_phases (
  id                    TEXT PRIMARY KEY,
  athlete_id            TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('base', 'threshold', 'sharpen', 'taper', 'off')),
  start_week            TEXT NOT NULL,
  end_week              TEXT NOT NULL,
  focus                 TEXT DEFAULT '',
  cutback_every_n_weeks INTEGER,
  created_by            TEXT NOT NULL DEFAULT '',
  created_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_athlete_phases ON athlete_phases(athlete_id, start_week);

-- Every time a plan guardrail was overridden: who, when, which rule, why.
CREATE TABLE IF NOT EXISTS plan_override_log (
  id         TEXT PRIMARY KEY,
  athlete_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  actor_id   TEXT NOT NULL,
  rule       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  target     TEXT DEFAULT '',             -- the week (Monday) or date it was for
  detail     TEXT DEFAULT '',             -- what the guardrail said
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_override_log ON plan_override_log(athlete_id, created_at);

-- Checkpoints on the way to a goal, like "4:36-4:38 by 2026-12-19". A race target is seconds (a range when low < high).
CREATE TABLE IF NOT EXISTS goal_milestones (
  id          TEXT PRIMARY KEY,
  goal_id     TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  person_id   TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  label       TEXT DEFAULT '',
  target_low  REAL,
  target_high REAL,
  by_date     TEXT DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goal_milestones ON goal_milestones(goal_id);
