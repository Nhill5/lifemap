# Nutrition — design

## Intent
Food lives in LifeMap the way the rest of the plan does: Muse writes the meal plan (with calories and macros), the user taps "Ate it" or "Skipped", and adds anything off-plan by hand with its numbers. Five small buckets (calories, protein, carbs, fat, water) fill through the day against a pace line. Mainly Muse, sometimes by hand.

## Goals
- A diet phase with daily targets: name, start/end date, kcal, protein, carbs, fat, water.
- Meals per day: time, name, what's in it, kcal/protein/carbs/fat, planned / eaten / skipped, added by Muse or the user.
- Water per day (a running total).
- Nutrition page (desktop + iPhone, per the canvas design): Today so far (5 filling buckets with a pace line), today's meals with Ate it / Skip, Add food, last 7 days vs plan.
- Quick log gets "Log food" and "Log water".
- Agent API so Muse can set the phase, plan meals (one or a week at a time), mark eaten/skipped, add off-plan food, log water, and read a day.

## Non-goals
- Food database / automatic calorie lookup.
- Weight tracking here (weight stays a goal's progress / Fitbit).
- Undo for meal changes in Activity (logged, not undoable, in this version).
- Recipes, grocery lists.

## Anti-goals
- Red or shaming states for going over or missing a target ("palette never punishes").
- Another account's meals reachable (RLS + agent API `own()` everywhere).

## Constraints
- Stack fixed; new tables ship with RLS (`user_id = auth.uid()`) in the same migration and are added to the BOLA test.
- Agent API: `own()` / `insertOwn()` / `updateOwn()`, every write in `agent_actions`, routes in both ROUTES and openapi.ts (spec test).
- Times are the user's local HH:MM; dates YYYY-MM-DD (same as blocks).

## Approaches
1. **Meals table + targets + water (picked).** Clean data for the design and for Muse; most work.
2. Meals as calendar blocks: clutters the calendar, macros don't belong on blocks.
3. Daily totals via track-it: no meal plan to tap.
User picked 1.

## Decided how
- **`nutrition_plans`**: id, user_id, name, start_date, end_date (nullable = open), kcal, protein_g, carbs_g, fat_g, water_ml (all nullable numbers), bucket_id (nullable). **A plan applies to the dates in its range** (my call): the plan for a date is the one whose start_date ≤ date ≤ end_date (or open). Setting a new plan closes the previous open plan at `new.start_date − 1`, so history keeps the old targets. No `active` flag.
- **bucket_id is a label only** (my call): it colours the page and links to the bucket; eating to plan does not change consistency scores.
- **`meals`**: id, user_id, date, time (nullable), name, items (text, nullable), kcal, protein_g, carbs_g, fat_g (nullable numerics), status (`planned | eaten | skipped | dropped`), on_plan (boolean: true when created as planned, false for food added already eaten), eaten_at, added_by (`you` or the api key name), created_at. **Dropped** (my call) works like blocks: kept for the log, left out of every read and name lookup.
- **`water_logs`**: user_id, date, ml — one row per day (unique). Adding can be negative to correct a mis-tap; the total never goes below 0 (my call). The app shows − / + buttons.
- **Totals** count `eaten` meals only (on- or off-plan). **Pace line** (my calls): Σ macros of on-plan meals (planned, eaten or skipped; not dropped) whose time ≤ now, ÷ the target; untimed meals count at the end of the day. If the plan totals less than the target, the line ends below 100%, which is honest about the plan. **Water pace** is linear from the user's wake time to sleep time (profile; default 07:00–22:00). Pure functions in `src/lib/nutrition.ts`, unit tested.
- **Statuses**: "Ate it" sets eaten (+eaten_at); "Skipped" sets skipped; both reversible in the app.
- **Agent API**: `GET /v1/nutrition?date=` (plan, targets, meals, totals, water); `POST /v1/nutrition/plan` (set the phase); `POST /v1/meals` (one meal or `meals: [...]` up to 50; `replace: true` first drops the still-`planned` meals on the dates sent, never eaten or skipped ones — default false, my call); `PATCH /v1/meals/{ref}`; `POST /v1/meals/{ref}/eaten`, `/skipped`, `/drop` (sets `dropped`); `POST /v1/water` (`ml` or `cups`, adds to the day; negative corrects, floor 0).
- **Navigation**: desktop rail item "Nutrition"; on iPhone it's reached from Today (a small Nutrition card) and the quick log, since the tab bar is full.

## Left to the builder
Exact layout within the canvas design; the 7-day table's columns; the add-food form's fields order; rounding of macros (whole grams, whole kcal).
