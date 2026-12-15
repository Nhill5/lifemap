# Frontend Redesign (remaining screens) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the Field-direction redesign for every existing screen: Goals (G1), bucket page (C4), Activity, calendar provenance, iOS sheets and quick log, Training, Settings, mirrors, onboarding and login.

**Architecture:** Same stack and data paths as today (React + Supabase hooks, CSS tokens in `src/index.css`). Each screen keeps its current behaviour; layout and styling move to the new tokens and shared classes (`.td-card`, `.chip`, `.agent-tag`, `.btn-ghost`, `.seg`, `BucketVessel`). New derivable logic goes in `src/lib/` with unit tests.

**Tech Stack:** React 18, TypeScript, Vite, Supabase JS, Vitest.

**Spec:** Design canvas "LifeMap rework — desktop design directions" (artifact b54fdadc-d87a-4446-88ba-fd1bbf18b0de): C2 (Today), C4 (bucket detail), G1 (Goals), "The rest of the app" row (Calendar, Training, Nutrition, Agent activity, Documents), Settings · light theme, and the "iPhone, native pass" row.

## Global Constraints

- Stack is fixed (CLAUDE.md): no new libraries.
- Palette never punishes: no red. Misses and "behind" use `--warm` / `--soft-*` tokens.
- Colours only through tokens in `src/index.css`; both `[data-theme="light"]` and dark must read correctly.
- Touch targets ≥ 44px; real `<button>` / `<a>` / `<label>`; icon-only buttons get `aria-label`.
- Breakpoint 900px: desktop rail layout above, iPhone tab-bar layout below.
- Motion respects `prefers-reduced-motion` and the Motion: off setting (`body.no-motion`).
- CI gate per PR: `npm run typecheck`, `npm run build`, `npm run test:unit`.
- No database or agent-API changes in this plan (Documents, Nutrition, the steps migration and steps-for-Muse are separate, backend-first work).

## Review Focus

- Empty account (no buckets, no goals, no blocks): every screen shows a calm empty state, no crash, no NaN%.
- Bucket with no chief goal and no cadence: Goals shows "No goal yet", fill 0, chip "Not set up", bars all zero.
- Agent action whose target block was later deleted or already undone: Activity and calendar marks skip it quietly.
- Long titles (60+ chars) on cards, timeline blocks and activity rows: truncate or wrap, never overflow the card.
- Light theme on every rebuilt screen: no hardcoded white/black text on tinted fills.

---

### Task 1: Goals screen (G1) — finish and verify

**Files:** Modify `src/pages/BucketsPage.tsx` (done), `src/index.css` (done); Create `src/hooks/useBucketWeeks.ts` (done).

**Interfaces:** Produces `useBucketWeeks(weeks = 12): { byBucket: Record<bucketId, number[]>, firstMonday: string, loading }` (oldest week first, current week last).

- [ ] Typecheck, build, unit tests pass.
- [ ] Render check of shelf + detail in dark and light, desktop and 390px (preview harness with sample props).
- [ ] Commit `feat(goals): G1 bucket shelf with week-by-week bars and steps`.

### Task 2: Bucket page (C4)

**Files:** Modify `src/pages/BucketDetailPage.tsx`, `src/index.css`.

- [ ] Hero becomes C4 header: bucket name (accent), chief goal title, deadline line, big % + status chip from `useBucketFills` row for this bucket, and a `BucketVessel size="lg"` beside it.
- [ ] Remaining sections (supporting goals, steps, track-it, schedule-it, notes, retire) sit in `.td-card` sections with the shared heading style; drop `Eyebrow` uppercase labels and left-border accents.
- [ ] Verify + commit `feat(goals): C4 bucket page`.

### Task 3: Activity page

**Files:** Create `src/pages/ActivityPage.tsx`, `src/lib/activity.ts`, `src/test/activity.test.ts`; Modify `src/App.tsx` (route `/activity`), `src/components/layout/AppShell.tsx` (rail item, title), `src/components/today/ChangesCard.tsx` (link to `/activity`), `package.json` (`test:unit`).

**Interfaces:** Produces `groupByDay(actions: {created_at: string}[], today: string): { label: string; items: T[] }[]` with labels "Today", "Yesterday", or "Mon, Dec 7".

- [ ] Test: `groupByDay` puts same-day items together, newest day first, labels Today/Yesterday/weekday.
- [ ] Page: filter seg (Everyone / per assistant name), day groups, each row = agent tag, time, summary, Undo (when `undoable && !undone_at`), undone rows dimmed. On touch, swipe left reveals Undo (pointer events, translateX, threshold 60px).
- [ ] Verify + commit `feat(activity): full change history with undo`.

### Task 4: Calendar provenance (MUSE tags, moved-from)

**Files:** Create `src/lib/provenance.ts`, `src/hooks/useAgentMarks.ts`, `src/test/provenance.test.ts`; Modify `src/components/day/DayTimeline.tsx`, `src/pages/DayPage.tsx`, `src/index.css`, `package.json`.

**Interfaces:** `agentMarks(actions: {summary, api_keys, undone_at, changes: {table: string; id: string; before: Row|null; after: Row|null}[]}[], date: string): { created: Set<blockId>; moved: { id: string; who: string; fromStart: string; fromEnd: string | null }[] }` — only `table === 'blocks'`, only not-undone actions, `moved` when `before.start_time !== after.start_time` and `before.date === date`.

- [ ] Tests: create → in `created`; time change → in `moved` with old times; undone action ignored; other tables ignored.
- [ ] Timeline: blocks in `created` show a small agent tag; each `moved` entry draws a dashed ghost at the old time, labelled "Moved by {who}".
- [ ] Verify + commit `feat(calendar): show what assistants created or moved`.

### Task 5: iOS sheet + quick log

**Files:** Modify `src/components/ui/Sheet.tsx` + sheet CSS; Create `src/components/today/QuickLog.tsx`; Modify `src/components/layout/AppShell.tsx` (+ button on Today header).

- [ ] Sheet on phones: grabber, 12px top radius, slide-up, safe-area bottom padding; desktop keeps centred panel.
- [ ] Quick log sheet (from + on Today): grouped list of actions that already exist — Log workout (`/workout`), Add a to-do (`/day` add sheet via `?add=1`), Add a block now (`/day?at=HH:MM` rounded to 15 min), Evening mirror, Bucket notes (picker → `/buckets/:id/notes`).
- [ ] Verify + commit `feat(ios): native-style sheets and quick log`.

### Task 6: Training

**Files:** Modify `src/pages/WorkoutBookPage.tsx`, `src/pages/WorkoutPage.tsx`, `src/index.css`.

- [ ] Replace voice-font headings and inline surface styles with `.td-card` sections, mono numbers, `.chip` for PRs; keep every control and flow.
- [ ] Verify + commit `style(training): redesign workout book and logger`.

### Task 7: Settings

**Files:** Modify `src/pages/SettingsPage.tsx`, `src/index.css`.

- [ ] Sections as grouped cards (Appearance, Buckets, Connected assistants, Notifications, Fitbit, Account) following "Settings · light theme"; keys list uses `.agent-tag`; revoke uses neutral/warm, not red.
- [ ] Verify + commit `style(settings): grouped sections`.

### Task 8: Mirrors, onboarding, login

**Files:** Modify `src/pages/EveningMirrorPage.tsx`, `src/pages/WeeklyMirrorPage.tsx`, `src/pages/OnboardingPage.tsx`, `src/pages/LoginPage.tsx`, `src/index.css`.

- [ ] Swap remaining `var(--font-voice)` and atmospheric styling for the new type scale and cards; LoginPage mark uses the 3×3 bucket logo from the rail.
- [ ] Verify + commit `style: mirrors, onboarding and login`.

### Task 9: Ship

- [ ] Whole-branch review; one PR per feature branch in stack order; wait for green `checks`; report preview links.
