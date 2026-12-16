# LifeHub backend (Supabase)

Everything server-side lives here: the Postgres schema, the edge functions,
and a few hand-run admin scripts. The React app talks to Postgres directly
through `supabase-js`; there is no separate API server. **Row Level Security
is the wall** between users: every table allows a row only to its owner
(`user_id = auth.uid()`), and denies everything else by default.

```
supabase/
├── migrations/     the schema, in order (date-prefixed SQL)
├── functions/      Deno edge functions
│   ├── agent-api/          REST API for AI assistants (Muse, Claude, …)
│   ├── fitbit-auth/        Fitbit OAuth: start + callback, tokens encrypted
│   ├── fitbit-sync/        pulls steps, sleep, resting HR, weight
│   ├── send-notification/  sends one Web Push, within the daily budget
│   └── notify-dispatch/    pg_cron tick: who is due a notification now
└── maintenance/    admin SQL you run by hand (not migrations)
```

## Data model in one paragraph

A user has up to five **buckets** (life areas; six if `profiles.max_buckets`
allows). Each bucket owns one colour slot, which is both its identity and its
colour. A bucket holds **goals** (`chief_goals`: one primary "chief" plus
supporting goals) and **sub-goals**: `schedule_it` (recurring, puts **blocks**
on the calendar), `track_it` (a daily meter) or `step` (a milestone, never on
the calendar). One-off to-dos are **tasks**. A **block** is a slot on a day,
timed or untimed, and defaults to done (assume-adherence: only misses get
logged). A day becomes measurable once it's committed in **day_plans**; the
consistency score only counts committed days.

## Migrations

Applied with the Supabase MCP `apply_migration` tool, **not** `supabase db
push` (the remote history doesn't match these file names). New tables must
ship their RLS policy in the same migration, and get added to
`src/test/bola.test.ts`.

| Migration | What it adds |
|---|---|
| `20260604000001_initial_schema` | The Phase-1 schema (§19): every table, enum and owner-only RLS policy |
| `20260605000001_complete_onboarding_rpc` | `complete_onboarding()`: buckets + first goals in one transaction |
| `20260605_block_status_dropped` | `dropped` block status (soft delete) |
| `20260605_tasks_is_major` | `tasks.is_major` for the Week view |
| `20260606_chief_goal_progress` | Dated measurements of a goal's real value (the pace needle) |
| `20260606_fitbit_lockdown_and_connections` | Fitbit tokens server-only; `fitbit_connections` status table |
| `20260606_push_subscriptions` | Web Push subscriptions per device |
| `20260609_blocks_optional_time` | Untimed blocks (to-dos for a day) |
| `20260609_sub_goals_recurrence` | Weekday + time recurrence on schedule-it sub-goals |
| `20260610_blocks_description` | Free-text notes on a block |
| `20260612_bucket_notes` | Sketch/notes canvas per bucket |
| `20260612_notify_cron` | pg_cron job that calls `notify-dispatch` |
| `20260612_workout_book` | Named workouts and reusable templates |
| `20260910_multiple_goals_per_bucket` | One chief + supporting goals; `set_primary_chief_goal()` |
| `20260911_user_delete_unblock` | Trigger so deleting an auth user cascades cleanly |
| `20261206_agent_actions` | Assistant activity log + `undo_agent_action()` |
| `20261206_agent_api_keys` | Hashed API keys for assistants |
| `20261207_agent_api_rate_limit` | `agent_api_authenticate()`: auth + rate limit in one call |
| `20261207_agent_api_structure` | DB side of assistant edits to buckets/goals/sub-goals |
| `20261215_sub_goal_steps` | `step` sub-goals (milestones off the calendar) |
| `20261216_nutrition` | Diet phases, meals, daily water |
| `20261216_add_water` | `add_water()`: race-free water logging |
| `20261217_delete_my_account` | `delete_my_account()`: self-serve account deletion |
| `20261218_sixth_bucket_slot` | Optional 6th (teal) bucket slot, per account |

After a schema change, regenerate `src/lib/database.types.ts` (Supabase MCP
`generate_typescript_types`) and run `npm run test:bola`.

## Edge functions

| Function | Auth | Triggered by |
|---|---|---|
| `agent-api` | `Bearer lm_live_…` key (`verify_jwt: false`) | An assistant calling the REST API |
| `fitbit-auth` | user JWT on `start`; none on the OAuth callback | Settings → Connect Fitbit |
| `fitbit-sync` | user JWT | Settings → Fitbit → Sync now |
| `send-notification` | `x-notify-secret` header | Server-side only |
| `notify-dispatch` | `x-notify-secret` header | pg_cron, every ~15 minutes |

Secrets (service-role key, Fitbit client secret and token key, VAPID private
key, notify secret) exist only as function environment variables. None of
them ever gets a `VITE_` prefix.

### agent-api layout

The largest function, split by concern so each file reads on its own:

```
agent-api/
├── index.ts            route table + request handler (start here)
├── core/
│   ├── http.ts         JSON responses, HttpError, body parsing
│   ├── db.ts           service-role client + tenant-isolation helpers
│   ├── auth.ts         API-key lookup and rate limiting
│   ├── context.ts      per-request context, validation, labels
│   ├── queries.ts      shared reads and column snapshots
│   └── resolve.ts      "the workout block" → one of the caller's rows
├── endpoints/          read · blocks · tasks · logging · workouts · structure · nutrition · plan
├── next.ts             pure logic, unit-tested by vitest
└── openapi.ts          the published spec (GET /v1/openapi.json)
```

Because it runs on the service role, it **bypasses RLS**; `core/db.ts` is where
isolation is enforced instead (every read through `own()`, every write through
`insertOwn()` / `updateOwn()`). User-facing docs: [`docs/agent-api.md`](../docs/agent-api.md).

### Deploying a function

Supabase MCP `deploy_edge_function`, sending **every** file of the function
(for agent-api: `index.ts`, `next.ts`, `openapi.ts`, `core/*`, `endpoints/*`)
with `verify_jwt` as in the table above. The Supabase CLI's account gets 403s
on function deploys for this project.

Check the agent API before and after with:

```bash
deno check --node-modules-dir=none supabase/functions/agent-api/index.ts
npx vitest run src/test/next.test.ts       # pure logic + spec/route parity
npx vitest run src/test/agent-api.test.ts  # end to end against the live function
```

## Maintenance scripts

Run by hand in the Supabase SQL editor. Each one says at the top what it does
and which line to edit. Run `preflight_user_data.sql` before anything
destructive; none of these can be undone.

| Script | Purpose |
|---|---|
| `allow_sixth_bucket.sql` | Give one account the 6th bucket slot |
| `delete_account.sql` | Delete one account and all its data, by email |
| `reset_user_data.sql` | Wipe one account's data but keep the login |
| `preflight_user_data.sql` | Count an account's rows before a reset/delete |
| `delete_all_but_real_account.sql`, `delete_dummy_user.sql`, `activate_test_account.sql`, `fix_dummy_user_login.sql` | Test-account housekeeping |
