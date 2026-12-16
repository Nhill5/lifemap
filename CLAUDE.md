# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

LifeHub: a dark-mode-default productivity PWA ("mirror, not map"). React 18 + Vite + TypeScript + Tailwind + Framer Motion on the front end; Supabase (Postgres, Auth, Edge Functions, pg_cron) on the back end; deployed to Vercel as a static SPA (`vercel.json` rewrites everything to `index.html`). The stack is fixed: don't swap in other libraries. In particular there is no canvas library: "zoom" between Now / Day / Week / Buckets is done with Framer Motion transitions between React screens.

Product source of truth: `Productivity/uploads/spec_file-1780531294645.md`. Code comments cite its sections (e.g. "§19 data model", "§21 palette", "§24 security", "§25 dogfood feedback"). `Productivity/lifemap/*.jsx` and `Productivity/screenshots/` are the original design prototype. They are reference only and are not part of the build. `.claude/CLAUDE-CODE-HANDOFF.md` is the original Phase-1 build brief.

## Commands

```bash
npm run dev          # Vite dev server
npm run build        # production build (vite build; does NOT typecheck)
npm run typecheck    # tsc -b — run this separately, build won't catch type errors
npm run preview      # serve dist/

npx vitest run src/test/timeline.test.ts   # pure unit tests (no network)
npm run test:bola                          # RLS/BOLA security gate (see below)
npm run test:unit                          # pure unit tests (what CI requires)
npm run test:live                          # BOLA + agent API e2e against the live project
npx vitest run src/test/timeline.test.ts -t "packOverlaps"   # single test by name (always pass a file — see below)
```

There's no lint script. Tests live only in `src/test/**/*.test.ts` (node environment, `@` alias available).

**`npm run test:bola` (and a bare `npx vitest run`) hit the live cloud Supabase project.** They need `SUPABASE_SERVICE_ROLE_KEY` in `.env`, create throwaway users, and check that User A can't read any of User B's rows through PostgREST. Run it after any schema or RLS change, and add each new user-data table to it.

## Architecture

- **Routing** (`src/App.tsx`): one `createBrowserRouter`. Every route except `/login` is wrapped in `ProtectedRoute`; `/` and unknown paths redirect to `/now`. Global providers: `AuthProvider` → `SettingsProvider` → `CelebrationProvider`. `FocusTimer` and `ReloadPrompt` are mounted app-wide.
- **Data access**: there's no API layer. Pages call feature hooks in `src/hooks/use*.ts`, and those hooks query Supabase directly with the typed client from `src/lib/supabase.ts` (`createClient<Database>`). Hooks scope by `user.id` from `useAuth()`, but **RLS is the real wall**. Multi-step writes that have to be atomic go through Postgres RPCs (e.g. `complete_onboarding`, `set_primary_chief_goal`) defined in migrations.
- **Types**: `src/lib/database.types.ts` is generated Supabase types; regenerate it after a schema change. `src/types/index.ts` holds the hand-written domain types (mirroring §19) that the hooks and pages use.
- **Pure logic in `src/lib/`**: consistency scoring (`consistency.ts`: rolling ratio, no streaks, never resets to zero, parked buckets excluded, life-GPA rollup), recurrence expansion, week math, pace, timeline layout (`timeline.ts`), notification helpers. Keep new derivable logic here, as pure functions, so it can be unit tested.
- **Domain model**: a user has at most 5 **buckets**. Each bucket owns one of 5 fixed accent slots (`school | work | fitness | looks | hobby`, see `src/lib/accent.ts`); the slot is both the bucket's identity and its color, and that is what enforces the cap. A bucket has goals in `chief_goals` (at most one active `is_primary` chief plus supporting goals, enforced by a partial unique index), sub-goals tagged `schedule_it` or `track_it`, tasks, and day **blocks**. Blocks use assume-adherence (status defaults to done; only misses get logged). Plans are committed through `day_plans`.
- **Styling**: design tokens are CSS variables in `src/index.css` (`--bg`, `--surface`, `--text-dim`, the five bucket accents, `--warm`, radii, `--ease`). Tailwind maps onto those variables, and much of the styling lives in plain CSS classes in `index.css`. Bucket color is always `var(--<slot>)` via `accent(slot)`. Fonts: Fraunces (`font-voice`) for "voice"/copy lines, Hanken Grotesk for UI.
- **PWA**: `vite-plugin-pwa` uses `autoUpdate` with `skipWaiting`/`clientsClaim`, so a new deploy takes over immediately. `public/push-sw.js` is imported into the generated service worker to handle Web Push.
- **Supabase backend** (`supabase/`):
  - `migrations/`: date-prefixed SQL. Every table has RLS with `user_id = auth.uid()`, deny by default. New tables must ship their RLS policies in the same migration.
  - `functions/`: Deno edge functions. `fitbit-auth` / `fitbit-sync` (OAuth; tokens are server-side only), `send-notification` (Web Push with a ~4/day budget and quiet hours; authenticated by the `x-notify-secret` header, not a JWT), and `notify-dispatch` (fired by the pg_cron job in `20260612_notify_cron.sql`).
  - `maintenance/`: hand-run admin SQL (account reset/delete). These are not migrations.

## Agent API (`supabase/functions/agent-api/`)

A REST API that lets assistants such as Muse read and change a user's LifeHub with a personal `lm_live_` key from Settings → Connected assistants. User-facing docs are in `docs/agent-api.md`; the public spec is served at `GET /v1/openapi.json`.

- **Files:** `index.ts` (route table + request handler), `core/` (`http`, `db` = the tenant-isolation helpers, `auth`, `context`, `queries`, `resolve`), `endpoints/` (one file per area: read, blocks, tasks, logging, workouts, structure, nutrition, plan), `next.ts` (pure logic: now/next, name matching, validation, ports of `consistency`/`pace`), `openapi.ts` (the spec). `next.ts` and `openapi.ts` contain no Deno APIs, so vitest imports them directly. Keep `ROUTES` in `index.ts`: a test reads it as text. Typecheck with `deno check --node-modules-dir=none supabase/functions/agent-api/index.ts`. `supabase/README.md` maps the whole backend.
- **Tenant isolation is the main risk.** The function runs on the service-role client, which bypasses RLS:
  - Reads go through `own()`, which pins `user_id`.
  - Inserts go through `insertOwn()` and updates through `updateOwn()`.
  - Any id a request names is resolved through `own()` first, so another user's id returns 404.
  - Keep every new query on these helpers.
- **Logic mirrors the app's hooks** (`useBlocks`, `useTrackIt`, `useWorkout`, …) so API changes look native in the app. When the app's behaviour changes, update the API's matching code.
- **Every write** is recorded in `agent_actions` with before/after snapshots. `undo_agent_action()` restores block and task changes.
- **Auth and rate limiting** happen together in `agent_api_authenticate()`, a DB function callable only by service_role.
- **Adding a route:** add it to `ROUTES` in `index.ts` and to `openapi.ts` (paths + `DOCUMENTED_ROUTES`). `src/test/next.test.ts` fails if the two disagree.
- **Deploying:**
  - Functions: Supabase MCP `deploy_edge_function` with `verify_jwt: false`, sending every file (`index.ts`, `next.ts`, `openapi.ts`, `core/*.ts`, `endpoints/*.ts`).
  - Migrations: MCP `apply_migration`.
  - Don't use `supabase db push`: the remote migration history doesn't match the local files. The CLI's account also gets 403s for function deploys and for reading secrets.
- **Tests:** `npx vitest run src/test/next.test.ts` (unit + spec) and `npx vitest run src/test/agent-api.test.ts`. The latter runs end to end against the live function with throwaway users and needs `SUPABASE_SERVICE_ROLE_KEY`.

## Workflow — `main` is protected

- `main` is production (Vercel deploys it to lifemap-silk.vercel.app). It only accepts changes through a **pull request whose `checks` job passes**: typecheck, build and `test:unit` (`.github/workflows/ci.yml`). This applies to admins too. Never push to `main` and never force-push.
- Every change: branch (`feat/…`, `fix/…`) → push → `gh pr create` → wait for green `checks` → merge. Vercel builds a preview for every branch.
- `live-tests` (BOLA + agent API e2e) run on `main` after merge, and only once the `SUPABASE_SERVICE_ROLE_KEY` repo secret is set.
- CI doesn't deploy Supabase. After merging a migration or an `agent-api` change, apply/deploy it via MCP (see Agent API above).
- Releases are tagged `vX.Y.Z` on `main` (`v1.0.0` is the agent-API release).

## Rules that are easy to violate

- **Secrets never get a `VITE_` prefix.** Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are exposed to the client. The service-role key, Fitbit secrets, VAPID private key and notify secret live only in Edge Function env vars (the service-role key also appears in local `.env`, but only for tests).
- **"The palette never punishes"**: no red or aggressive error states. Show misses as neutral/dimmed or with `--warm`.
- **Voice for microcopy**: short, second person, present tense; warm at a slip, firm when there's something to act on, never shaming; celebrate specifically ("New deadlift PR — 315").
- Don't build out-of-scope features (AI/intelligence layer, Month zoom, billing, social, native/Apple Health, two-way calendar sync) unless asked. Architect so they can be added later; keep it Capacitor-wrapper-friendly.
- Workflow: small feature branches with conventional commits (`feat(scope): …`, `fix(scope): …`), one PR per feature. PRs are reviewed by CodeRabbit.
