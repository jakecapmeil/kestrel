-- The pace range the day's plan asked for ("Easy 8:00-8:45/mi" -> '480-525', seconds per mile), stamped on each run with
-- planned_type and planned_miles, so an easy day run well faster than planned is no longer "On plan" (log.js dayPlanTag).
-- NULL: not stamped yet (the log stamps it the first time it shows the day); '': the plan gave no pace.
-- Run before deploying code that reads it (npm run migrate:remote). Undo: migrations_AI/0019_planned_pace.down.sql.
ALTER TABLE workouts ADD COLUMN planned_pace TEXT;
