# LifeMap Agent API: build plan

**Goal:** let an AI assistant (Meta's Muse first, but any agent that can call a REST API) read from and act on LifeMap, so LifeMap becomes the system that tells me what to do next, reminds me, and takes changes by conversation.

**Repo:** `~/lifemap` (GitHub `Nhill5/lifemap`). React 18 + TypeScript + Vite PWA on Vercel, Supabase (Postgres + RLS + Deno edge functions + pg_cron).

---

## 0. Before you start

- [ ] The working tree is on `feat/multiple-goals-per-bucket` with **uncommitted changes** in `src/hooks/useBlocks.ts`, `src/hooks/useBucketPanorama.ts`, `src/hooks/useProposals.ts` and `src/index.css`. **Ask me what to do with them** before branching. Don't stash, discard or commit them on your own.
- [ ] Create the branch `feat/agent-api` from the agreed base.
- [ ] Read these first; they set the conventions to follow:
  - `supabase/migrations/20260604000001_initial_schema.sql`: the core tables and enums
  - `supabase/migrations/20260910_multiple_goals_per_bucket.sql`: `chief_goals.is_primary`, `set_primary_chief_goal()`
  - `supabase/functions/notify-dispatch/index.ts`: the edge-function style (self-contained single file, service-role client, secret header, `json()` helper, timezone helpers)
  - `supabase/functions/fitbit-sync/index.ts`: user-JWT auth, then a service-role client
  - `src/test/bola.test.ts`: the security test pattern (two users, cross-tenant access must return 0 rows)
  - `src/pages/NowPage.tsx`, `src/hooks/useToday.ts`, `src/hooks/useDayPlan.ts`, `src/hooks/useProposals.ts`: the existing "what's now/next" and planning logic

### Facts about the data model that matter here
- Every user-owned table has `user_id` and an `owner_only` RLS policy (`user_id = auth.uid()`).
- `blocks`: `date`, `start_time`/`end_time` (both **nullable**, so null means an untimed to-do), `status` ∈ `planned|done|missed|moved|dropped`, `source` ∈ `sub_goal|task|external`, plus `description`, `sub_goal_id` and `task_id`.
- `tasks`: `status` ∈ `todo|done|dropped`, `due_date`, `is_major`, `rollover_count`, `completed_at`, `bucket_id` and `chief_goal_id`.
- `chief_goals`: there can be several active goals per bucket, and exactly one has `is_primary`. Use `set_primary_chief_goal()` and don't touch the flag directly.
- `sub_goals`: `type` ∈ `schedule_it|track_it`, `cadence_per_week`, `daily_target`, `recurrence_days`, `recurrence_time`, `recurrence_duration_min`.
- `track_logs` (progress on track_it sub-goals), `fitbit_data` (`steps|sleep|resting_hr|active_minutes`), `workouts` → `workout_exercises` → `workout_sets`, `journal_entries` (`scope` day|week), `events` (the celebration/feed log), `chief_goal_progress`.
- "Removing" follows the app's convention: set `status = 'dropped'`, never `DELETE`.

### About Muse (verify, don't assume)
From third-party sources: Muse does **not** connect to MCP servers. It supports **custom API connectors**: you give it a base URL, and it sends `Authorization: Bearer <key>`, with the key entered through Muse's credential prompt. Meta's own docs for this weren't checked. The API is plain REST with bearer auth so it works with Muse, Claude or anything else whatever the details turn out to be. Look at Meta's current docs before writing the Muse setup note in Phase 5.

---

## Phase 1: API keys

**Migration** `supabase/migrations/2026120X_agent_api_keys.sql`:

```sql
create table public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  name         text not null,                       -- e.g. "Muse"
  prefix       text not null,                       -- first 8 chars, shown in UI
  key_hash     text not null unique,                -- sha256 of the full key; plaintext never stored
  scopes       text[] not null default '{read}',    -- 'read', 'write'
  last_used_at timestamptz,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz
);
```
- Turn on RLS with an owner policy. The owner can select and revoke (update `revoked_at`), but **`key_hash` must never be sent to the browser**. Expose a view or RPC that leaves it out, or select explicit columns.
- RPC `create_api_key(p_name text, p_scopes text[])` (SECURITY DEFINER, `auth.uid()`-scoped): generates the key `lm_live_<32+ random bytes, base64url>`, stores the hash, and returns the plaintext **once**.

**Settings UI** (`src/pages/SettingsPage.tsx`): a "Connected assistants" section with a list of keys (name, prefix, scopes, last used), plus Create (name + "allow changes" toggle → shows the key once with a copy button and a warning) and Revoke.

**Done when:** I can create, see and revoke a key in Settings, and the plaintext appears only once.

---

## Phase 2: `agent-api` edge function (read)

New file `supabase/functions/agent-api/index.ts`, self-contained like `notify-dispatch`, with `verify_jwt = false` in `supabase/config.toml`.

**Auth middleware**
1. Read `Authorization: Bearer lm_live_…`, sha256 it, and look it up in `api_keys` where `revoked_at is null`. Return 401 if it's missing or invalid.
2. Resolve `user_id` and `scopes`, and update `last_used_at` (throttling to once a minute is fine).
3. **Tenant isolation:** the function uses the service-role client, which bypasses RLS. Every query **must** go through a helper that adds `.eq('user_id', userId)`, and any write that takes an id must first confirm the row belongs to `userId`. For child tables without `user_id` (`workout_exercises`, `workout_sets`), check ownership through the parent `workouts` row. This is the main security risk in the project; Phase 4 tests it.
4. Simple rate limit (for example 60 requests/min per key) and CORS off, since this is server-to-server.
5. Work out the user's local date and time from `profiles.timezone` (reuse `localParts` from `notify-dispatch`). Every "today" means the user's local today.

**Response style:** a JSON body that agents can read easily. Every response includes a short `summary` string in plain English that a voice assistant can read out as is, plus structured `data`. Times are `HH:MM` local, and the user's timezone is included.

**Read endpoints**

| Method & path | Returns |
|---|---|
| `GET /v1/me` | timezone, wake/sleep time, accountability dial, local now |
| `GET /v1/today?date=` | the day's blocks (timed, then untimed), tasks due, whether the day plan is committed, done/remaining counts |
| `GET /v1/next` | **current block, next block, and the best thing to do now** (see the "next" logic below) |
| `GET /v1/week?date=` | blocks per day for the week, sub-goal cadence status (scheduled/done vs `cadence_per_week`) |
| `GET /v1/goals` | buckets (state, color) → active chief goals (primary first, progress vs target, deadline) → sub-goals |
| `GET /v1/tasks?status=todo&due_before=` | task list |
| `GET /v1/metrics?days=7` | Fitbit averages and trend, workouts count and recent PRs, track_it hit rate, consistency |
| `GET /v1/journal?days=7` | recent journal entries |

**"Next" logic** (shared module `agent-api/next.ts`, kept pure and unit-tested). In order:
1. If a timed block is happening now → that block.
2. Otherwise, if a timed block starts in ≤ 15 min → "get ready for X".
3. Otherwise, with free time before the next timed block, the highest-ranked open item that fits: overdue `is_major` tasks → due-today tasks → untimed blocks for today → the primary chief goal's sub-goal that is furthest behind its weekly cadence.
4. If the day plan isn't committed and it's before noon → "commit today's plan".
Return `{ now, next, suggestion, reason }`. `reason` explains the choice in one sentence. Before writing this, read `NowPage.tsx`/`useToday.ts` and match any rules they already use, so the app and the API don't disagree.

**Done when:** with a key, `curl` against every endpoint returns my real data, and an invalid or revoked key returns 401.

---

## Phase 3: write endpoints + activity log

All writes need the `write` scope (403 without it). Validate every body (types, enums, `HH:MM`, dates, string lengths), and return the updated object plus a `summary` ("Moved Workout to 6:00–7:00pm today.").

| Method & path | Does |
|---|---|
| `POST /v1/blocks` | add a block (`title`, `date`, optional `start_time`/`end_time`/`description`, optional `task_id`/`sub_goal_id`; `source` defaults to `task`/`sub_goal` from the link, otherwise `external`) |
| `PATCH /v1/blocks/:id` | reschedule or edit (time, date, title, description) |
| `POST /v1/blocks/:id/complete` · `/drop` | set status to `done` / `dropped` |
| `POST /v1/tasks` | create a task (`title`, `due_date`, `bucket_id` or bucket **name**, `is_major`) |
| `PATCH /v1/tasks/:id` · `POST /v1/tasks/:id/complete` · `/drop` | edit / complete (set `completed_at`) / drop |
| `POST /v1/track` | log a track_it value for a sub-goal (`sub_goal_id` or title match, `value`, `date`) |
| `POST /v1/goals/:id/progress` | log chief-goal progress (follow how `chief_goal_progress` is written today) |
| `POST /v1/journal` | add a journal entry (`body`, scope `day` by default) |
| `POST /v1/workouts` | log a workout: `[{exercise: name, sets: [{reps, weight, unit}]}]`; resolve the exercise by name (global or own) and create an own exercise if none matches |
| `POST /v1/reminders` | schedule a one-off push reminder (`at` local datetime, `title`, `body`); see Phase 6 |

**Friendly lookups:** agents will say "the workout block", not a UUID. Support `?match=<text>` resolution on blocks, tasks and sub-goals (case-insensitive, today's items first). If several items match, return **409** with the candidates so the agent can ask me which one, rather than guessing.

**Hard rules:** no `DELETE` endpoints, no changes to profiles, auth, keys or buckets, and no bulk operations over 20 items.

**Activity log migration:** `agent_actions(id, user_id, api_key_id, method, path, target_table, target_id, before jsonb, after jsonb, created_at)`, owner-read RLS. Every write records before/after. Add an **"Assistant activity"** list in Settings (the last 50 changes) with **Undo** for block/task edits (restore `before`).

**Done when:** I can reschedule a block, complete a task and log a workout with `curl`. Each change shows up in the app and in the activity list, and Undo works.

---

## Phase 4: security and tests

- [ ] Extend `src/test/bola.test.ts`, or add `src/test/agent-api.test.ts` in the same style: user A's key must get **nothing** from user B, on every read endpoint, and on every write endpoint using B's ids (expect 404, not 403, so existence doesn't leak).
- [ ] Test: a revoked key → 401; a read-only key on a write → 403; malformed bodies → 400; a `match` ambiguity → 409.
- [ ] Unit tests for `next.ts` (vitest) covering: mid-block, between blocks, empty day, uncommitted plan, overdue major task, cross-midnight timezone.
- [ ] `npm run typecheck` and `npm run build` pass.

---

## Phase 5: connect Muse

- [ ] Deploy: `supabase db push`, then `supabase functions deploy agent-api`.
- [ ] Write `docs/agent-api.md`: base URL `https://<project>.supabase.co/functions/v1/agent-api/v1`, auth, every endpoint with an example, and the 409 disambiguation flow.
- [ ] Add a short **OpenAPI 3 spec** at `GET /v1/openapi.json` (unauthenticated). Agents that read specs will discover the endpoints themselves.
- [ ] Check Meta's current Muse docs for custom API connectors, then write the step-by-step for adding LifeMap to Muse in `docs/agent-api.md`. If Muse turns out to need something different (OAuth, MCP, a manifest), stop and tell me before building it.
- [ ] Suggested first prompts to try in Muse: "What should I be doing right now?", "Move my workout to 6pm", "I did 3 sets of 10 bench at 185", "How am I doing on my goals this week?"

---

## Phase 6: proactive reminders ("tell me what to do next")

Builds on the existing `notify-dispatch` + `push_subscriptions` + `notifications_log` + the 15-minute pg_cron job.

- [ ] Add a `notification_type` value `next_up` (migration `ALTER TYPE … ADD VALUE`).
- [ ] In `notify-dispatch`: ~5 min before each timed `planned` block, send "Up next: X at 3:00". Respect quiet hours, `DAILY_BUDGET` (consider a separate budget for `next_up`) and the accountability dial (gentle = fewer). Dedupe per block (store `block_id` in the log, or add a column).
- [ ] Drift catch: if a timed block ended over 15 min ago and is still `planned`, nudge "Did you finish X?" (the `drift_catch` type already exists, so check whether it's half-built).
- [ ] One-off reminders from `POST /v1/reminders`: a `scheduled_reminders` table (user_id, fire_at timestamptz, title, body, sent_at) that dispatch picks up.

---

## Phase 7: Google Calendar sync (separate PR)

Do this after Phases 1–5 are merged.

- [ ] Google OAuth with the `calendar.events` scope through a `gcal-auth` edge function (mirror `fitbit-auth`, tokens in a locked-down `google_connections` table like `20260606_fitbit_lockdown_and_connections.sql`).
- [ ] **Inbound:** a cron function pulls today's and the next 7 days' events into `blocks` with `source = 'external'` and a new `external_id` column (upsert, not duplicate; events cancelled in Google → `dropped`).
- [ ] **Outbound:** LifeMap blocks are written to a dedicated "LifeMap" Google calendar, so Muse's built-in Google Calendar connector sees my plan even without the custom API.
- [ ] Conflict rule: Google wins for `external` blocks, and LifeMap wins for blocks it created.
- [ ] Connect/disconnect in Settings.

---

## Later / optional

- An in-app chat (Claude API with tool use, calling the same `agent-api` functions) so I can talk to LifeMap directly in the PWA.
- A "proposal" mode for big changes (for example re-planning the whole day): the agent creates a pending change, and I approve it in the app. Note that the existing `useProposals` hook is the sub-goal scheduling engine, not an approval queue, so this would be new.
- An MCP endpoint, if Muse adds MCP support, or so Claude can use LifeMap as a connector.

## Working rules
- One phase per commit (or small PR). Run typecheck, build and the BOLA tests before each one.
- Follow the existing code style and comment voice. Edge functions stay single-file.
- Never commit `.env` or keys. Never log API keys or Fitbit/Google tokens.
- Don't change existing RLS policies or existing migrations; only add new migrations.
- When something in this plan conflicts with how the app already works, follow the app and tell me.
