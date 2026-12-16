// The agent API: lets an assistant (Muse, Claude, anything that speaks REST)
// read LifeHub with a personal key from Settings → Connected assistants.
//
//   GET   /v1/me | today | next | week | goals | tasks | metrics | journal
//   POST  /v1/today/commit
//   POST  /v1/blocks · /v1/tasks · /v1/track · /v1/journal · /v1/workouts
//   PATCH /v1/blocks/:id · /v1/tasks/:id
//   POST  /v1/blocks/:id/complete|drop · /v1/tasks/:id/complete|drop
//   POST  /v1/goals/:id/progress
//   POST  /v1/buckets · PATCH /v1/buckets/:id · POST /v1/buckets/:id/archive
//   POST  /v1/goals · PATCH /v1/goals/:id · POST /v1/goals/:id/drop
//   POST  /v1/sub-goals · PATCH /v1/sub-goals/:id · POST /v1/sub-goals/:id/drop
//
// Any :id may be a UUID or plain text ("workout") matched against titles;
// more than one match → 409 with candidates, so the assistant asks.
//
// Auth is `Authorization: Bearer lm_live_…`. Only sha256(key) is stored
// (20261206_agent_api_keys.sql), so we hash and look it up. Deployed with
// verify_jwt=false — there's no Supabase JWT here; the key IS the auth.
//
// TENANT ISOLATION. This runs on the service-role client, which bypasses RLS.
// Every read goes through own(), which pins `.eq(user_id, uid)`; nested rows
// (workout sets, a block's bucket) are only reached through an owned parent,
// and embedded buckets are re-checked against uid before anything is shown.
// Writes: inserts go through insertOwn() (user_id forced to the caller),
// updates through updateOwn() (`.eq(user_id, uid)` on every one), and every
// id a request names is first resolved through own() — another user's id is
// simply "not found". The few direct svc calls are the key lookup (agent_api_authenticate),
// the activity log, child rows of a workout this request just created, the
// exercise library (pinned to the caller or the shared library), and the
// PR history (inner-joined to the caller's workouts).
//
// Public, no key: GET /v1/openapi.json (the spec agents read) and GET /v1
// (a pointer to it). Both are static — no user data.
//
// Server-to-server: no CORS. Every response carries a plain-English `summary`
// a voice assistant can read aloud, plus structured `data`, in the user's
// local time (profiles.timezone).
//
// LAYOUT
//   index.ts          this file: the route table and the request handler
//   core/http.ts      JSON responses, HttpError, body parsing
//   core/db.ts        service-role client + the tenant-isolation helpers
//   core/auth.ts      API-key lookup and rate limiting
//   core/context.ts   per-request context, validation and label helpers
//   core/queries.ts   shared read queries and column snapshots
//   core/resolve.ts   "the workout block" -> one of the caller's rows
//   endpoints/*.ts    one file per area (read, blocks, tasks, logging,
//                     workouts, structure, nutrition, plan)
//   next.ts           pure logic (no Deno APIs), unit-tested by vitest
//   openapi.ts        the published spec, checked against ROUTES by a test
import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { hhmm, localParts } from "./next.ts"
import { openapi } from "./openapi.ts"
import { json, fail, bad, readBody, HttpError, type Json } from "./core/http.ts"
import { own, SUPABASE_URL } from "./core/db.ts"
import { authenticate } from "./core/auth.ts"
import { plural, type Ctx } from "./core/context.ts"
import * as read from "./endpoints/read.ts"
import * as blocks from "./endpoints/blocks.ts"
import * as tasks from "./endpoints/tasks.ts"
import * as logging from "./endpoints/logging.ts"
import * as workouts from "./endpoints/workouts.ts"
import * as structure from "./endpoints/structure.ts"
import * as nutrition from "./endpoints/nutrition.ts"
import * as plan from "./endpoints/plan.ts"

const DOCS_URL = "https://github.com/Nhill5/lifemap/blob/main/docs/agent-api.md"

/* ------------------------------------------------------------------ */
/*  Routing                                                             */
/* ------------------------------------------------------------------ */

type Handler = (ctx: Ctx) => unknown
interface Route { method: "GET" | "POST" | "PATCH"; re: RegExp; run: Handler; write: boolean }

const R = (method: Route["method"], pattern: string, run: Handler): Route => ({
  method, run, write: method !== "GET",
  re: new RegExp("^" + pattern.replace(":ref", "([^/]+)") + "$"),
})

const ROUTES: Route[] = [
  R("GET", "/v1/me", read.me), R("GET", "/v1/today", read.today), R("GET", "/v1/next", read.next), R("GET", "/v1/week", read.week),
  R("GET", "/v1/goals", read.goals), R("GET", "/v1/tasks", read.tasks), R("GET", "/v1/metrics", read.metrics), R("GET", "/v1/journal", read.journal),
  R("POST", "/v1/today/commit", plan.commitDay),
  R("POST", "/v1/blocks", blocks.createBlock),
  R("PATCH", "/v1/blocks/:ref", blocks.patchBlock),
  R("POST", "/v1/blocks/:ref/complete", ctx => blocks.blockStatus(ctx, "done")),
  R("POST", "/v1/blocks/:ref/drop", ctx => blocks.blockStatus(ctx, "dropped")),
  R("POST", "/v1/tasks", tasks.createTask),
  R("PATCH", "/v1/tasks/:ref", tasks.patchTask),
  R("POST", "/v1/tasks/:ref/complete", ctx => tasks.taskStatus(ctx, "done")),
  R("POST", "/v1/tasks/:ref/drop", ctx => tasks.taskStatus(ctx, "dropped")),
  R("POST", "/v1/track", logging.track),
  R("POST", "/v1/goals/:ref/progress", logging.goalProgress),
  R("POST", "/v1/journal", logging.journalWrite),
  R("POST", "/v1/workouts", workouts.logWorkout),
  R("POST", "/v1/buckets", structure.createBucket),
  R("PATCH", "/v1/buckets/:ref", structure.renameBucket),
  R("POST", "/v1/buckets/:ref/archive", structure.archiveBucket),
  R("POST", "/v1/goals", structure.createGoal),
  R("PATCH", "/v1/goals/:ref", structure.patchGoal),
  R("POST", "/v1/goals/:ref/drop", structure.dropGoal),
  R("POST", "/v1/sub-goals", structure.createSubGoal),
  R("PATCH", "/v1/sub-goals/:ref", structure.patchSubGoal),
  R("POST", "/v1/sub-goals/:ref/drop", structure.dropSubGoal),
  R("POST", "/v1/sub-goals/:ref/complete", structure.completeStep),
  R("GET", "/v1/nutrition", nutrition.nutrition),
  R("POST", "/v1/nutrition/plan", nutrition.setPlan),
  R("POST", "/v1/meals", nutrition.createMeals),
  R("PATCH", "/v1/meals/:ref", nutrition.patchMeal),
  R("POST", "/v1/meals/:ref/eaten", ctx => nutrition.mealStatus(ctx, "eaten")),
  R("POST", "/v1/meals/:ref/skipped", ctx => nutrition.mealStatus(ctx, "skipped")),
  R("POST", "/v1/meals/:ref/drop", ctx => nutrition.mealStatus(ctx, "dropped")),
  R("POST", "/v1/water", nutrition.logWater),
]

/* ------------------------------------------------------------------ */
/*  Handler                                                             */
/* ------------------------------------------------------------------ */

Deno.serve(async (req: Request) => {
  const url = new URL(req.url)
  // Path arrives as /agent-api/v1/… (or /functions/v1/agent-api/v1/… locally).
  const i = url.pathname.indexOf("/agent-api")
  const path = (i >= 0 ? url.pathname.slice(i + "/agent-api".length) : url.pathname).replace(/\/+$/, "") || "/"

  // Public, static, before auth: the spec and a pointer to it.
  if (req.method === "GET" && (path === "/v1/openapi.json" || path === "/v1")) {
    const base = `${SUPABASE_URL}/functions/v1/agent-api`
    const body = path === "/v1"
      ? { name: "LifeHub Agent API", summary: "Read and update your LifeHub plan. Start with the OpenAPI spec.", openapi: `${base}/v1/openapi.json`, docs: DOCS_URL }
      : openapi(base)
    return json(body, 200, { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" })
  }

  const matches = ROUTES.map(r => ({ r, m: r.re.exec(path) })).filter(x => x.m)
  const hit = matches.find(x => x.r.method === req.method)

  const caller = await authenticate(req)
  if (!caller) return fail(401, "unauthorized", "That LifeHub key isn't valid. Create a new one in Settings → Connected assistants.")

  if (!hit) {
    if (matches.length) return fail(405, "method not allowed", `Use ${matches.map(x => x.r.method).join(" or ")} for ${path}.`)
    return fail(404, "not found", `No endpoint ${path}. Try GET /v1/next, /v1/today, /v1/week, /v1/goals, /v1/tasks, /v1/metrics, /v1/journal, /v1/nutrition or /v1/me.`)
  }
  const needScope = hit.r.write ? "write" : "read"
  if (!caller.scopes.includes(needScope)) {
    return fail(403, "forbidden", needScope === "write"
      ? "This key is read-only. Create one with \"Allow changes\" on to make changes."
      : "This key can't read.")
  }

  if (caller.retryAfter > 0) {
    return json({ error: "rate limited", summary: `Too many requests — try again in ${plural(caller.retryAfter, "second")}.` },
      429, { "Retry-After": String(caller.retryAfter) })
  }

  try {
    const body = hit.r.write ? await readBody(req) : {}
    let ref: string | null = null
    if (hit.m![1] !== undefined) {
      try { ref = decodeURIComponent(hit.m![1]).trim() } catch { bad("bad id in the path") }
      if (!ref) bad("missing id in the path")
      if (ref!.length > 200) bad("id or match text too long")
    }
    const res = await own(caller.uid, "profiles", "timezone, wake_time, sleep_time, accountability_dial, max_buckets", "id").maybeSingle()
    if (res.error) throw new Error(res.error.message)
    const profile = (res.data ?? {}) as Json
    const tz = (profile.timezone as string) || "UTC"
    const local = localParts(tz)
    const ctx: Ctx = {
      uid: caller.uid, keyId: caller.keyId, tz, today: local.date, nowMin: local.minutes, profile,
      params: url.searchParams, method: req.method, path, ref, body,
    }

    const out = (await hit.r.run(ctx)) as { summary: string; data: unknown; action_id?: string | null }
    return json({
      summary: out.summary, data: out.data,
      ...(hit.r.write ? { action_id: out.action_id ?? null } : {}),
      timezone: tz, local: { date: local.date, time: hhmm(local.minutes) },
    }, hit.r.write && out.action_id ? 201 : 200)
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message, e.summary, e.extra)
    console.error("agent-api", req.method, path, e instanceof Error ? e.message : e)
    return fail(500, "server error", "Something went wrong on LifeHub's side.")
  }
})
