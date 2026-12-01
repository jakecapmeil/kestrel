-- Undoes migrations/0015_personal_plan.sql. Existing tables (plan_changes, goals) were not changed, so nothing else to restore.
DROP TABLE IF EXISTS goal_milestones;
DROP TABLE IF EXISTS plan_override_log;
DROP TABLE IF EXISTS athlete_phases;
DROP TABLE IF EXISTS athlete_plan_days;
DROP TABLE IF EXISTS athlete_plan_weeks;
DELETE FROM d1_migrations WHERE name = '0015_personal_plan.sql';
