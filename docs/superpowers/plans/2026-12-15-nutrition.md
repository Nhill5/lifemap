# Nutrition Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Muse plans meals with macros, the user taps Ate it / Skipped or adds food, and five buckets (kcal, protein, carbs, fat, water) fill against a pace line.

**Architecture:** Three new tables with RLS; pure logic in `src/lib/nutrition.ts`; one hook (`useNutrition`) for the page and quick log; new agent-API routes on the existing `own()`/`insertOwn()`/`updateOwn()` helpers with pure validation in `next.ts`.

**Tech Stack:** Postgres (Supabase), React + TS, Vitest, Deno edge function.

**Spec:** `docs/superpowers/specs/2026-12-15-nutrition-design.md`

## Global Constraints
- Stack fixed, no new libraries (CLAUDE.md).
- Every new table: RLS `user_id = auth.uid()` in the same migration; added to `src/test/bola.test.ts` (seed a User B row, assert invisible).
- Agent API: reads via `own()`, writes via `insertOwn()`/`updateOwn()`, every write `record()`ed (meals/water: `undoable: false`); new routes in `ROUTES` and `openapi.ts` (`DOCUMENTED_ROUTES`).
- Palette never punishes: over/under target uses `--warm` / soft chips, never red.
- Dates `YYYY-MM-DD`, times local `HH:MM`, like blocks.
- Work on a branch off `staging`; PR into `staging`.

## Review Focus
- No plan for a date (no targets): buckets show amounts with no pace line and "No targets set"; no NaN.
- Meal with null macros: counts as 0 in totals and pace, still listed.
- Untimed planned meals: pace counts them only at end of day; the list puts them last.
- `replace: true` on a week that has eaten/skipped meals: those survive; only `planned` on the sent dates are dropped.
- Water corrections below zero: total floors at 0.

---

### Task 1: Database
**Files:** Create `supabase/migrations/20261216_nutrition.sql`; Modify `src/lib/database.types.ts`, `src/types/index.ts`, `src/test/bola.test.ts`.

**Interfaces — Produces:** tables `nutrition_plans(id, user_id, name, start_date, end_date, kcal, protein_g, carbs_g, fat_g, water_ml, bucket_id, created_at)`, `meals(id, user_id, date, time, name, items, kcal, protein_g, carbs_g, fat_g, status, on_plan, eaten_at, added_by, created_at)` with `status in ('planned','eaten','skipped','dropped')`, `water_logs(user_id, date, ml, updated_at, primary key (user_id, date))`, `ml >= 0`. Types `NutritionPlan`, `Meal`, `WaterLog`, `MealStatus`.
- [ ] Write migration (tables, checks, indexes on (user_id, date), RLS owner-only policy each, `GRANT SELECT, INSERT, UPDATE, DELETE … TO authenticated`).
- [ ] BOLA: seed one User B row per table; add the three names to `directTables`.
- [ ] Types; `npm run typecheck` passes.
- [ ] Commit `feat(nutrition): tables`.

### Task 2: Pure logic
**Files:** Create `src/lib/nutrition.ts`, `src/test/nutrition.test.ts`; Modify `package.json` (`test:unit`).

**Interfaces — Produces:**
- `planForDate(plans: Plan[], date: string): Plan | null` — start ≤ date ≤ (end ?? ∞), latest start wins.
- `dayTotals(meals: Meal[]): Macros` — eaten only, nulls as 0, dropped ignored. `Macros = { kcal, protein_g, carbs_g, fat_g }`.
- `macroPace(meals: Meal[], key: keyof Macros, nowMin: number, target: number | null): number | null` — % (0–100) of target from on-plan, non-dropped meals with time ≤ now; untimed count only when nowMin ≥ 1440; null when no target.
- `waterPace(nowMin, wake = '07:00', sleep = '22:00'): number` — linear 0→100 between wake and sleep, clamped.
- `dayVsPlan(totals: Macros, plan: Plan | null): 'hit' | 'under' | 'over' | 'none'` — kcal within ±10% of target = hit.
- [ ] Tests first (each function, including Review Focus cases), watch RED.
- [ ] Implement, GREEN, add to `test:unit`, commit `feat(nutrition): pure logic`.

### Task 3: Data hook
**Files:** Create `src/hooks/useNutrition.ts`.

**Interfaces — Produces:** `useNutrition(date: string) → { plan, meals, water, loading, error, markEaten(m), markSkipped(m), reopen(m), addMeal(p: NewMeal), dropMeal(m), addWater(ml: number), refetch }`; `NewMeal = { name, items?, time?, kcal?, protein_g?, carbs_g?, fat_g? }` (added already eaten, `on_plan: false`, `added_by: 'you'`). Every write checks `error` and surfaces a warm note (like `useSteps`).
- [ ] Implement; typecheck; commit `feat(nutrition): data hook`.

### Task 4: Nutrition page, Today card, quick log
**Files:** Create `src/pages/NutritionPage.tsx`, `src/components/nutrition/AddFoodSheet.tsx`, `src/components/today/NutritionCard.tsx`; Modify `src/App.tsx` (`/nutrition`), `AppShell.tsx` (rail item + title), `QuickLog.tsx` (Log food, Log water), `NowPage.tsx` (card), `index.css`.
- [ ] Page per the canvas design: phase header (name, day N of M, targets), "Today so far" with five `BucketVessel`s (pace from Task 2), meals list (time, name, items, macros, Ate it / Skipped / reopen / remove), Add food (sheet), water − / +, last-7-days table (`<table>`, per tables rules), date strip to change day. Empty state when no plan.
- [ ] Today card: calories and protein mini-buckets + next planned meal + link.
- [ ] Render check with sample props (dark/light, desktop/390px); commit `feat(nutrition): page, Today card, quick log`.

### Task 5: Agent API
**Files:** Modify `supabase/functions/agent-api/next.ts` (pure `mealColumns`, `planColumns`, `planForDate` port), `index.ts`, `openapi.ts`, `docs/agent-api.md`, `src/test/next.test.ts`.

**Interfaces — Produces:** `GET /v1/nutrition?date=`; `POST /v1/nutrition/plan`; `POST /v1/meals` (`{...meal}` or `{ meals: [...], replace? }`, ≤ 50); `PATCH /v1/meals/{ref}`; `POST /v1/meals/{ref}/eaten|skipped|drop`; `POST /v1/water` (`ml` or `cups` = 240 ml, may be negative, floor 0). Meal refs resolve by id or name within ±7 days (today wins ties), dropped excluded.
- [ ] Tests first for `mealColumns` (required name; macros ≥ 0; time HH:MM; date default today), `planColumns`, `planForDate`; RED → GREEN.
- [ ] Handlers + routes + spec; spec test passes; `deno check` passes; docs updated.
- [ ] Commit `feat(agent-api): nutrition`.

### Task 6: Ship to staging
- [ ] Apply migration via MCP `apply_migration`; deploy agent-api (MCP); verify live `openapi.json` matches local and `/v1/nutrition` without key → 401.
- [ ] Push branch, PR into `staging`, green checks, merge; report staging link.
