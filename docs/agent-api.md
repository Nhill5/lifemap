# LifeHub Agent API

Let an AI assistant (Meta's Muse, Claude, or anything that can call a REST API) read your LifeHub and, if you allow it, make changes: move a block, finish a to-do, log a workout.

- **Base URL:** `https://icbqwrlndzuflnasffbl.supabase.co/functions/v1/agent-api`
- **OpenAPI spec (no key needed):** `<base>/v1/openapi.json`. Point an assistant here and it learns everything below.
- **Auth:** `Authorization: Bearer lm_live_…`

## Keys

Create keys in **LifeHub → Settings → Connected assistants**.

| | Read-only (default) | With "Allow changes" |
|---|---|---|
| GET endpoints | ✓ | ✓ |
| POST/PATCH endpoints | 403 | ✓ |

- **The key is shown once.** Copy it straight into the assistant's credential prompt, never into a chat.
- **Revoking is immediate and permanent.** The next request with that key gets 401.
- LifeHub stores only a hash of the key. The key list shows each key's prefix and when it was last used.

## Responses

Every response looks like this:

```json
{
  "summary": "Get ready for Gym at 6pm. Gym starts in 12 min.",
  "data": { "…": "endpoint-specific details" },
  "timezone": "America/Chicago",
  "local": { "date": "2026-12-07", "time": "17:48" }
}
```

- **`summary`** is one or two plain sentences written to be read aloud, so an assistant can just say it.
- **Times** are your local `HH:MM` (24-hour), and **dates** are `YYYY-MM-DD` in your timezone. The timezone is the one your phone reports, saved automatically when you open the app.
- **Writes** also return `action_id`, the entry in *Settings → Assistant activity*. Status is `201` when something changed and `200` when there was nothing to change.

| Status | Meaning |
|---|---|
| 400 | Bad input; `error` names the field (`start_time must be HH:MM (24-hour)`) |
| 401 | Missing, malformed or revoked key |
| 403 | Read-only key used for a change |
| 404 | Nothing of yours by that id or name |
| 405 | Wrong method for that path |
| 409 | The name matches several things; see `candidates` |
| 429 | Over 60 requests a minute for this key; see `Retry-After` |

## Referring to things by name

Anywhere a path takes an id, you can use plain text instead:

```bash
curl -X POST "$BASE/v1/blocks/workout/complete" -H "Authorization: Bearer $LM_KEY"
```

How a name is matched:
- An exact title (case-insensitive) beats a partial match.
- If several items match and exactly one of them is today, that one wins.
- Otherwise the response is **409** with up to 5 `candidates`, nearest first. The summary asks the question, for example *"Which one — Call mom 12pm–12:30pm tomorrow or Call mom 12pm–12:30pm Thursday 2026-12-10?"*. Ask the user, then retry with the chosen candidate's `id`.

Blocks are searched from a week back to a week ahead. Tasks are searched among open to-dos.

## Read

```bash
export BASE=https://icbqwrlndzuflnasffbl.supabase.co/functions/v1/agent-api
export LM_KEY=lm_live_...        # in your own terminal; don't paste keys into chats
h=(-H "Authorization: Bearer $LM_KEY")
```

| Endpoint | What you get |
|---|---|
| `GET /v1/me` | Timezone, local date and time, wake/sleep times |
| `GET /v1/today?date=` | The day's blocks (timed by start, then to-dos), whether it's committed, counts, yesterday's leftovers, tasks due |
| `GET /v1/next` | The current block, the next block, and **one suggestion with a reason** |
| `GET /v1/week?date=` | Monday–Sunday blocks per day, plus each recurring sub-goal's scheduled/done vs weekly target |
| `GET /v1/goals` | Buckets → goals (chief first) with current value, target, deadline and pace → sub-goals |
| `GET /v1/tasks?status=todo\|done\|dropped\|all&due_before=` | Up to 100 tasks |
| `GET /v1/metrics?days=7` | Fitbit averages and trend, workouts and PRs, track-it hit rate, 14-day consistency and life GPA |
| `GET /v1/journal?days=7` | Journal entries, newest first |

```bash
curl -s "${h[@]}" "$BASE/v1/next" | jq -r .summary
# → Keep going on Deep work — 35 min left. Deep work runs until 11am.
```

**How `/v1/next` decides.** The current and next block follow the app's Now screen exactly. When you have at least 15 minutes free, it suggests the first of these that applies:
1. A major to-do
2. Any to-do
3. A task that's due
4. Something left planned from yesterday
5. The sub-goal furthest behind its weekly target, preferring each bucket's chief goal

Before noon on a day you haven't committed, it suggests committing the plan.

## Write (needs an "Allow changes" key)

| Endpoint | Body | Does |
|---|---|---|
| `POST /v1/blocks` | `title`, `date?`, `start_time?`, `end_time?`, `description?`, `bucket?` (id or name), `is_major?`, `task_id?`, `sub_goal_id?` | Adds a block. A start time with no end runs an hour; no times makes it a to-do. |
| `PATCH /v1/blocks/{ref}` | any of `title`, `description`, `date`, `start_time`, `end_time` | Moves or edits. A new start keeps the duration; `start_time: null` makes it untimed. |
| `POST /v1/blocks/{ref}/complete` · `/drop` | — | Marks it done, or takes it off the plan (its to-do too) |
| `POST /v1/tasks` | `title`, `due_date?`, `bucket?`, `is_major?` | Adds a to-do; it shows on its due date (default today) |
| `PATCH /v1/tasks/{ref}` | any of `title`, `due_date`, `is_major`, `bucket` | Edits it; a new due date moves its planned block |
| `POST /v1/tasks/{ref}/complete` · `/drop` | — | Done or dropped, along with its planned blocks |
| `POST /v1/track` | `sub_goal` (id or title), `date?`, `rating?` (`hit`/`close`/`missed`), `value?` | Logs a daily tracker. A value with no rating is rated against the daily target: at or above it is hit, 75% or more is close. |
| `POST /v1/goals/{ref}/progress` | `value`, `date?` | Records the goal's current value (one per day) and returns the new pace |
| `POST /v1/journal` | `body`, `date?`, `scope?` | Adds to that day's journal; never overwrites |
| `POST /v1/today/commit` | `date?` (yesterday to 7 days ahead, default today) | Commits the day's plan, like the Commit button: first adds the day's fixed-day recurring blocks that aren't on it yet. Consistency only counts committed days. Already committed: 200 and nothing changes. Logged, but not undoable. |
| `POST /v1/workouts` | `date?`, `name?`, `block?`, `exercises: [{exercise, sets: [{reps, weight?, unit?}]}]` | Logs a workout. Exercises are matched by name; linking `block` marks it done; reports PRs. |

```bash
curl -s "${h[@]}" -X PATCH "$BASE/v1/blocks/workout" -H 'Content-Type: application/json' \
  -d '{"start_time":"18:00"}' | jq -r .summary
# → Moved Workout to 6pm–7pm today.

curl -s "${h[@]}" -X POST "$BASE/v1/workouts" -H 'Content-Type: application/json' \
  -d '{"block":"gym","exercises":[{"exercise":"Bench Press","sets":[{"reps":10,"weight":185},{"reps":10,"weight":185},{"reps":10,"weight":185}]}]}' \
  | jq -r .summary
# → Logged a workout: Bench Press 3×10 @ 185 lb. New Bench Press PR — 185 lb (was 175). Marked Gym done.
```

There is no DELETE. To remove something, drop it. There are no bulk endpoints, and a workout is capped at 20 exercises × 20 sets.

## Buckets, goals and sub-goals (needs an "Allow changes" key)

These shape your whole plan, so the spec tells assistants to **say what they're about to do and get a yes first**.

| Endpoint | Body | Does |
|---|---|---|
| `POST /v1/buckets` | `name?`, `slot?` (`school`/`work`/`fitness`/`looks`/`hobby`, plus `teal` on accounts allowed six), `goal?: {title, target_value?, baseline_value?, target_unit?, deadline?}` | Creates a life area, with its chief goal if `goal` is given. There's a limit of 5 buckets (6 if the account has the extra teal slot), one per colour slot; a taken slot falls back to the first free one; going past the limit is a **409**. |
| `PATCH /v1/buckets/{ref}` | `name` | Renames it |
| `POST /v1/buckets/{ref}/archive` | — | Retires it and clears its upcoming recurring blocks; past ones stay |
| `POST /v1/goals` | `bucket`, `title`, `target_value?`, `baseline_value?`, `target_unit?`, `deadline?`, `make_chief?` | Adds a goal. A bucket's first goal becomes its chief. The suggested limit is 3 per bucket. |
| `PATCH /v1/goals/{ref}` | any goal field, `make_chief: true` | Edits a goal, or makes it the chief |
| `POST /v1/goals/{ref}/drop` | — | Abandons it; its sub-goals are unlinked; if it was the chief, the next-oldest goal becomes chief |
| `POST /v1/sub-goals` | `title`, `goal` or `bucket`, `type?` (`schedule_it` default / `track_it` / `step`), `days?`, `time?`, `end_time?` or `duration_min?`, `cadence_per_week?`, `daily_target?`, `target_unit?`, `target_date?` | Adds a habit or a step. With `days`, the next **8 weeks** of blocks go on your calendar right away. A `step` is a milestone or someday item with an optional `target_date`; it never goes on the calendar. |
| `PATCH /v1/sub-goals/{ref}` | the same fields | Edits it; upcoming blocks are rebuilt to match, done ones are kept |
| `POST /v1/sub-goals/{ref}/drop` | — | Abandons it and clears its upcoming blocks |
| `POST /v1/sub-goals/{ref}/complete` | — | Ticks off a step. Edit it with `done: false` to reopen it. |

`days` accepts `["mon","wed","fri"]`, `[1,3,5]` (Sunday = 0), `"weekdays"`, `"weekends"` or `"daily"`.

```bash
curl -s "${h[@]}" -X POST "$BASE/v1/buckets" -H 'Content-Type: application/json' \
  -d '{"name":"Reading","goal":{"title":"Read 12 books","target_value":12,"baseline_value":0,"target_unit":"books","deadline":"2026-12-31"}}' | jq -r .summary
# → Created the Reading bucket with the goal "Read 12 books". Room for 1 more bucket.

curl -s "${h[@]}" -X POST "$BASE/v1/sub-goals" -H 'Content-Type: application/json' \
  -d '{"title":"Morning read","goal":"read 12 books","days":["mon","wed","fri"],"time":"06:00","duration_min":30}' | jq -r .summary
# → Added "Morning read" (Mon, Wed and Fri at 6am) to "Read 12 books". Put 25 blocks on your calendar for the next 8 weeks.
```

Try asking Muse:
- "Start a Reading bucket with a goal to finish 12 books by December."
- "Add a run on Monday, Wednesday and Friday at 6am to my fitness goal."
- "Move my morning read to 7."

## Nutrition (writes need an "Allow changes" key)

Muse plans meals with their macros; you tap **Ate it** or **Skip** on the Nutrition page, or add food yourself. Totals count eaten meals only.

| Endpoint | What it does |
|---|---|
| `GET /v1/nutrition?date=` | The diet phase for that day (targets), its meals, what's been eaten, and water. |
| `POST /v1/nutrition/plan` | Start a diet phase: `name`, `start_date` (default today), optional `end_date`, `kcal`, `protein_g`, `carbs_g`, `fat_g`, `water_ml`, `bucket`. The phase before it ends the day before; past days keep their targets. |
| `POST /v1/meals` | Plan one meal (`name`, `date`, `time`, `items`, macros), or `{ "meals": [...], "replace": true }` for a day or week (up to 50). `replace` removes only meals still planned on those dates. `"eaten": true` logs food that wasn't planned. |
| `PATCH /v1/meals/{id or name}` | Change a meal's details. |
| `POST /v1/meals/{id or name}/eaten` · `/skipped` · `/drop` | Same as Ate it, Skip, or removing it. |
| `POST /v1/water` | Add water: `ml` or `cups` (240 ml). Negative corrects a mistake; never below 0. |

```bash
curl -s -X POST "$LM/v1/meals" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"replace":true,"meals":[{"date":"2026-12-16","time":"07:45","name":"Oats + whey","kcal":540,"protein_g":42},{"date":"2026-12-16","time":"12:30","name":"Chicken rice bowl","kcal":640,"protein_g":52}]}' | jq -r .summary
# → Planned 2 meals.
```

Try asking Muse:
- "Set my diet phase: lean cut, 2,300 calories and 190 g protein until mid-January."
- "Plan my meals for tomorrow."
- "I had a protein bar, about 210 calories."

## Seeing and undoing what an assistant did

**Settings → Assistant activity** lists the last 50 changes, with which key made each one.
- **Block, to-do, bucket, goal and sub-goal changes have an Undo button.** It restores the previous state, or drops, archives or abandons something the assistant created. Recurring blocks a change cleared come back too.
- **If you've changed that item in the app since, Undo refuses** rather than overwriting your edit.
- **Tracker logs, goal progress, journal notes, workouts, meals and water can't be undone here.** They're still listed, so you can fix them in the app.

## Connect Muse

Meta's help pages describe custom connectors like this: you ask Muse to create one for a service that isn't in its list. Muse builds it from the service's API information and keeps the credential in its *Secure Credentials Store*. **Meta doesn't review custom connectors**, so only connect services you trust; you're connecting your own here.

1. **Create a key.** In LifeHub, go to Settings → Connected assistants and create a key named "Muse". Start read-only, with "Allow changes" off. Copy it.
2. **Ask Muse.** Something like:
   > Create a custom connector for LifeHub, my planner. Its OpenAPI spec is at https://icbqwrlndzuflnasffbl.supabase.co/functions/v1/agent-api/v1/openapi.json and it uses a Bearer token.
3. **Give Muse the key only when it asks for the credential,** in its credential prompt. Don't type it into the conversation.
4. **Try it:**
   - "What should I be doing right now?"
   - "What's on my plan today?"
   - "How am I doing on my goals this week?"
5. **When you're ready for changes:** create a second key with "Allow changes" on, swap it into the Muse connector, and revoke the read-only one. Then try:
   - "Move my workout to 6pm"
   - "I did 3 sets of 10 bench at 185"
   - "Add a to-do to call the bank tomorrow"
6. **To disconnect:** revoke the key in Settings. Muse loses access immediately.

Menu names in Muse may differ from these steps. If Muse asks for something this API doesn't offer (OAuth, MCP, a manifest), the API itself is still fine: tell the LifeHub maintainer rather than working around it.

## Other assistants

The spec is standard OpenAPI 3.1. Any tool that imports OpenAPI with bearer auth can use it the same way: custom GPT actions, Claude with a tool-use wrapper, and so on.

## For developers

- **Source:** `supabase/functions/agent-api/`
  - `index.ts`: auth, routing, endpoints
  - `next.ts`: pure logic (what's next, name matching, validation)
  - `openapi.ts`: the spec
- **Migrations:** `20261206_agent_api_keys.sql`, `20261206_agent_actions.sql`, `20261207_agent_api_rate_limit.sql`
- **Tests:** `npx vitest run src/test/next.test.ts` for unit tests and the spec. `npx vitest run src/test/agent-api.test.ts` runs end to end against the deployed function with throwaway users and needs `SUPABASE_SERVICE_ROLE_KEY` in `.env`.
