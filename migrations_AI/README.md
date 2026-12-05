# migrations_AI

Down migrations and the rollback helper for the migrations added with personal plans and meet entries. They live
outside `migrations/` because Wrangler applies every `.sql` file in that folder.

| Up | Down | Drops |
|---|---|---|
| `migrations/0015_personal_plan.sql` | `0015_personal_plan.down.sql` | athlete_plan_weeks, athlete_plan_days, athlete_phases, plan_override_log, goal_milestones |
| `migrations/0016_meet_entries.sql` | `0016_meet_entries.down.sql` | meet_events, meet_entries |
| `migrations/0017_meet_event_times.sql` | `0017_meet_event_times.down.sql` | the meet_events.start_time column |

```bash
node migrations_AI/rollback.mjs 0016            # local: undo 0016
node migrations_AI/rollback.mjs 0015 --remote   # real database: undo 0016, then 0015
```

Roll back the code first: once the tables are gone, the code that reads them fails. The older tables (plan_changes,
goals) are untouched by both migrations, so the plan falls back to exactly what it was before.
