-- Undoes migrations/0019_planned_pace.sql.
ALTER TABLE workouts DROP COLUMN planned_pace;
DELETE FROM d1_migrations WHERE name = '0019_planned_pace.sql';
