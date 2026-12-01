-- Strava, one way: Kestrel sets the shoes (and, if the runner opts in, a description) on the runner's own Strava runs.
--   strava_links: one row per connected runner. Tokens are encrypted; options = { shoes, description };
--     gear_map = { <Kestrel shoe id>: <Strava gear id> }.
--   strava_pushed: runs already matched on Strava, so each is touched once.
--   Run before deploying code that reads it (npm run migrate:remote).
CREATE TABLE strava_links (
  person_id    TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  athlete_id   TEXT NOT NULL DEFAULT '',
  access_enc   TEXT NOT NULL,
  refresh_enc  TEXT NOT NULL,
  expires_at   INTEGER NOT NULL DEFAULT 0,
  options      TEXT NOT NULL DEFAULT '{}',
  gear_map     TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT '',
  connected_at INTEGER NOT NULL DEFAULT 0,
  last_push_at INTEGER
);
CREATE TABLE strava_pushed (
  person_id          TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  workout_id         TEXT NOT NULL,
  strava_activity_id TEXT NOT NULL DEFAULT '',
  pushed_at          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (person_id, workout_id)
);
