-- A start time for each event at a meet, so the list reads as the meet's order of events ("10:30 AM 1600m").
-- Run before deploying code that reads it (npm run migrate:remote). Undo: migrations_AI/0017_meet_event_times.down.sql.
ALTER TABLE meet_events ADD COLUMN start_time TEXT NOT NULL DEFAULT '';
