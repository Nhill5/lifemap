# LifeMap

![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white) ![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?logo=supabase&logoColor=white) ![Tailwind](https://img.shields.io/badge/Tailwind-06B6D4?logo=tailwindcss&logoColor=white) ![PWA](https://img.shields.io/badge/PWA-enabled-5A0FC8)

A dark-mode-first productivity PWA that turns life goals into a daily plan, then holds you honestly accountable without shaming you. Goals live in **buckets**, each with a chief goal and sub-goals that are either scheduled or tracked. You plan the day, run it from a Now/Next view, log what happened, and get an evening and weekly "mirror".

> Status: Phase 1 complete, in active development. Built solo with AI pair-programming (Claude Code) against my own written spec, with security as a first-class requirement.

![Now screen](Productivity/screenshots/now.png)

## Features

- **Buckets, goals and onboarding:** 3 to 5 life buckets, a chief goal per bucket, sub-goals tagged schedule-it or track-it
- **Daily core:** morning plan, Now/Next focus, Day and Week views, global focus timer (Pomodoro, countdown, stopwatch)
- **Logging:** Evening Mirror, Weekly Mirror, bucket notes with a sketch canvas
- **Workout book:** exercises, sets, reps, weight, rest timer, workout history
- **Fitbit sync** through Supabase Edge Functions (tokens stay server-side)
- **Web push notifications** (PWA) dispatched by a scheduled Edge Function
- **Consistency score** computed on the fly, with a tone that never punishes
- **Agent API:** let an assistant like Meta's Muse read your day and, with permission, make changes. Personal revocable keys, an activity log with Undo, and an OpenAPI spec. See [docs/agent-api.md](docs/agent-api.md)

## Security design

- Row Level Security on every table, `user_id = auth.uid()`, deny by default (see `supabase/migrations/`)
- A **BOLA test** (`npm run test:bola`) signs in as one user and tries to read every table's data for a second user directly through the API. It also asserts that even the owner can't read Fitbit tokens
- Secrets are never `VITE_`-prefixed. Fitbit tokens, the service role key and LLM keys live only in Edge Function environment variables
- PKCE auth flow for the SPA
- The agent API runs on the service role, so every query is pinned to the caller in code. An end-to-end test (`src/test/agent-api.test.ts`) proves one user's key can't read or change another's data, and that the rate limit holds

## Tech

React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, React Router, Supabase (Postgres, Auth, Edge Functions, cron), vite-plugin-pwa / Workbox, Vitest, Vercel.

## Run it

```bash
git clone https://github.com/Nhill5/lifemap.git
cd lifemap
npm install
cp .env.example .env   # add your own Supabase URL and anon key
npm run dev
```

Apply the SQL in `supabase/migrations/` to your own Supabase project first.

- `npm run typecheck`: the TypeScript build
- `npm run test:unit`: pure unit tests, no secrets needed
- `npm run test:live`: the security (BOLA) and agent API tests against a real project; needs `SUPABASE_SERVICE_ROLE_KEY` in your local `.env` (never commit it)

Every pull request runs typecheck, build and the unit tests in CI, and `main` only accepts changes through a pull request that passes them.

## Project layout

```
src/pages/        Now, Day, Week, Workout, Weekly/Evening Mirror, Onboarding
src/hooks/        data hooks over Supabase
src/lib/          scoring, recurrence, pace and notification helpers
src/test/         unit tests, BOLA (cross-user access) test, agent API end-to-end test
supabase/         migrations (schema + RLS) and Edge Functions (Fitbit, push, agent-api)
docs/             agent API guide
Productivity/     original design prototype and screenshots
```

## What I learned

- With Supabase, Row Level Security is the only wall, so every table gets a policy from the first migration and a test that proves it from outside the UI.
- Anything with a `VITE_` prefix ships to the browser. Service keys and third-party tokens belong in Edge Functions only.
- Writing a spec first and reviewing every piece of AI-generated code as untrusted made it easier to keep each change small and reviewable.
