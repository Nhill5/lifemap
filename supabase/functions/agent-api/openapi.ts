// OpenAPI 3.1 description of the agent API — what an assistant (Muse, Claude,
// any OpenAPI-aware agent) reads to learn the endpoints. Pure, no Deno APIs,
// so vitest can check it covers every route (src/test/next.test.ts).
//
// Served unauthenticated at GET /v1/openapi.json. It describes shapes only —
// no user data — so it's safe to publish.

type Obj = Record<string, unknown>

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (schema: Obj) => ({ "application/json": { schema } })

const DATE = { type: "string", format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD, the user's local calendar" }
const TIME = { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "HH:MM, 24-hour, user's local time", example: "18:00" }
const TITLE = { type: "string", minLength: 1, maxLength: 200 }

const REF_PARAM = {
  name: "ref", in: "path", required: true,
  description: "The item's id, or plain text matched against titles (e.g. `workout`). " +
    "Exact title beats partial; today's item wins a tie; otherwise 409 with candidates.",
  schema: { type: "string", maxLength: 200 },
}
const DATE_PARAM = { name: "date", in: "query", required: false, description: "Defaults to the user's today.", schema: DATE }
const DAYS_PARAM = { name: "days", in: "query", required: false, description: "Window length, 1–90 (default 7).", schema: { type: "integer", minimum: 1, maximum: 90, default: 7 } }

const ok = (desc: string) => ({ description: desc, content: json(ref("Envelope")) })
const READ_ERRORS = {
  "400": { description: "A query parameter is invalid.", content: json(ref("Error")) },
  "401": { description: "Missing, invalid or revoked key.", content: json(ref("Error")) },
  "429": { description: "Over 60 requests a minute for this key. See Retry-After.", content: json(ref("Error")) },
}
const WRITE_ERRORS = {
  "400": { description: "The body is invalid; `error` names the field.", content: json(ref("Error")) },
  "401": READ_ERRORS["401"],
  "403": { description: "This key is read-only — create one with \"Allow changes\".", content: json(ref("Error")) },
  "404": { description: "Nothing of yours matches that id or name.", content: json(ref("Error")) },
  "429": READ_ERRORS["429"],
}
const AMBIGUOUS = { "409": { description: "More than one item matches. Ask the user which, then retry with its `id`.", content: json(ref("Ambiguous")) } }

function read(operationId: string, summary: string, description: string, parameters: Obj[] = []) {
  return { get: { operationId, summary, description, parameters, responses: { "200": ok(summary), ...READ_ERRORS } } }
}

function write(method: "post" | "patch", operationId: string, summary: string, description: string,
  opts: { body?: Obj; example?: Obj; byRef?: boolean } = {}) {
  return {
    [method]: {
      operationId, summary, description,
      parameters: opts.byRef ? [REF_PARAM] : [],
      ...(opts.body ? { requestBody: { required: true, content: { "application/json": { schema: opts.body, ...(opts.example ? { example: opts.example } : {}) } } } } : {}),
      responses: {
        "201": { description: "Done; logged to Assistant activity (`action_id`).", content: json(ref("WriteEnvelope")) },
        "200": { description: "Nothing to change (already in that state).", content: json(ref("WriteEnvelope")) },
        ...WRITE_ERRORS,
        ...(opts.byRef ? AMBIGUOUS : {}),
      },
    },
  }
}

const obj = (properties: Obj, required: string[] = []) => ({ type: "object", additionalProperties: false, properties, required })

export const AGENT_GUIDE = [
  "LifeMap is a personal planner: buckets (life areas) hold goals; the day is a list of blocks (timed or untimed to-dos).",
  "",
  "How to use this API well:",
  "- Every response has a short plain-English `summary`. Read it to the user as-is; use `data` for details.",
  "- Times are the user's local `HH:MM` (24-hour) and dates `YYYY-MM-DD` in their timezone (returned as `timezone`).",
  "- Refer to things by name: `/v1/blocks/workout/complete` works. If several match you get 409 with `candidates` — ask the user which one, then retry with that candidate's `id`.",
  "- For \"what should I do now?\" call GET /v1/next.",
  "- Writes need a key created with \"Allow changes\" (otherwise 403). Every change is listed in the app under Settings → Assistant activity, where block and to-do changes can be undone.",
  "- There is no delete. To remove something, drop it.",
].join("\n")

export function openapi(serverUrl: string): Obj {
  return {
    openapi: "3.1.0",
    info: { title: "LifeMap Agent API", version: "1.0.0", description: AGENT_GUIDE },
    servers: [{ url: serverUrl }],
    security: [{ bearerAuth: [] }],
    paths: {
      "/v1/me": read("getMe", "Who and when", "The user's timezone, local date and time, wake/sleep times and accountability dial."),
      "/v1/today": read("getToday", "The day's plan",
        "Blocks for a day (timed by start, then untimed to-dos), whether the plan is committed, done/remaining/overdue counts, yesterday's leftovers and tasks due.", [DATE_PARAM]),
      "/v1/next": read("getNext", "What to do right now",
        "The current block, the next block, and one suggestion with a one-sentence reason. Use this for \"what should I be doing?\"."),
      "/v1/week": read("getWeek", "The week at a glance",
        "Monday–Sunday blocks per day and each recurring sub-goal's weekly cadence (scheduled/done vs target).", [DATE_PARAM]),
      "/v1/goals": read("getGoals", "Goals and progress",
        "Buckets → active goals (chief first) with current value, target, deadline and pace → sub-goals with this week's progress."),
      "/v1/metrics": read("getMetrics", "How it's going",
        "Fitbit averages and trend, workouts and recent PRs, track-it hit rate, and 14-day consistency / life GPA.", [DAYS_PARAM]),

      "/v1/blocks": write("post", "addBlock", "Add a block",
        "Add something to a day. With start_time and no end_time it runs an hour. Without times it's an untimed to-do.",
        {
          body: obj({
            title: TITLE, date: DATE, start_time: TIME, end_time: TIME,
            description: { type: "string", maxLength: 2000 },
            bucket: { type: "string", description: "Bucket id or name (e.g. \"Fitness\")." },
            is_major: { type: "boolean" },
            task_id: { type: "string", format: "uuid" },
            sub_goal_id: { type: "string", description: "Sub-goal id or title; the block counts toward it." },
          }, ["title"]),
          example: { title: "Gym", start_time: "18:00", bucket: "Fitness" },
        }),
      "/v1/blocks/{ref}": write("patch", "editBlock", "Move or edit a block",
        "Reschedule (a new start_time keeps the duration), change the day, rename, or set start_time to null to make it untimed.",
        {
          byRef: true,
          body: obj({ title: TITLE, description: { type: ["string", "null"], maxLength: 2000 }, date: DATE, start_time: { ...TIME, type: ["string", "null"] }, end_time: { ...TIME, type: ["string", "null"] } }),
          example: { start_time: "18:00" },
        }),
      "/v1/blocks/{ref}/complete": write("post", "completeBlock", "Mark a block done", "Mark a block done.", { byRef: true }),
      "/v1/blocks/{ref}/drop": write("post", "dropBlock", "Drop a block", "Take a block off the plan (and its to-do, if it has one).", { byRef: true }),

      "/v1/tasks": {
        ...read("getTasks", "Task list", "Tasks with their bucket. Up to 100.", [
          { name: "status", in: "query", required: false, schema: { type: "string", enum: ["todo", "done", "dropped", "all"], default: "todo" } },
          { name: "due_before", in: "query", required: false, description: "Only tasks due before this date.", schema: DATE },
        ]),
        ...write("post", "addTask", "Add a to-do",
          "Add a to-do. It appears on its due date (default today) as an untimed item.",
          { body: obj({ title: TITLE, due_date: DATE, bucket: { type: "string", description: "Bucket id or name." }, is_major: { type: "boolean" } }, ["title"]), example: { title: "File taxes", due_date: "2026-12-12", is_major: true } }),
      },
      "/v1/tasks/{ref}": write("patch", "editTask", "Edit a to-do", "Rename, change the due date (its planned block moves with it), the bucket, or major.",
        { byRef: true, body: obj({ title: TITLE, due_date: DATE, is_major: { type: "boolean" }, bucket: { type: ["string", "null"] } }) }),
      "/v1/tasks/{ref}/complete": write("post", "completeTask", "Complete a to-do", "Mark a to-do done (and its planned blocks).", { byRef: true }),
      "/v1/tasks/{ref}/drop": write("post", "dropTask", "Drop a to-do", "Drop a to-do and its planned blocks.", { byRef: true }),

      "/v1/track": write("post", "logTrack", "Log a daily tracker",
        "Log a track-it goal for a day (one entry per day; logging again replaces it). Give a rating, or a value and the rating comes from the daily target.",
        {
          body: obj({
            sub_goal: { type: "string", description: "Track-it goal id or title (e.g. \"water\")." },
            date: DATE, rating: { type: "string", enum: ["hit", "close", "missed"] },
            value: { type: "number", minimum: 0 },
          }, ["sub_goal"]),
          example: { sub_goal: "water", value: 6 },
        }),
      "/v1/goals/{ref}/progress": write("post", "logGoalProgress", "Log progress on a goal",
        "Record the goal's current value (e.g. body weight) for a day; one value per day. Returns the new pace.",
        { byRef: true, body: obj({ value: { type: "number" }, date: DATE }, ["value"]), example: { value: 192 } }),
      "/v1/journal": {
        ...read("getJournal", "Recent journal entries", "Journal entries, newest first.", [DAYS_PARAM]),
        ...write("post", "addJournal", "Add to the journal",
          "Add a note to the day's journal. Adds to what's there; never overwrites.",
          { body: obj({ body: { type: "string", minLength: 1, maxLength: 5000 }, date: DATE, scope: { type: "string", enum: ["day", "week"], default: "day" } }, ["body"]), example: { body: "Felt focused after the morning walk." } }),
      },
      "/v1/workouts": write("post", "logWorkout", "Log a workout",
        "Log a workout. Exercises are matched by name (a new name creates it). Link the day's gym block to mark it done. New personal records are reported in the summary.",
        {
          body: obj({
            date: DATE, name: { type: "string", maxLength: 100 },
            block: { type: "string", description: "Block id or title to mark done (e.g. \"gym\")." },
            exercises: {
              type: "array", minItems: 1, maxItems: 20,
              items: obj({
                exercise: { type: "string", minLength: 1, maxLength: 100 },
                sets: {
                  type: "array", minItems: 1, maxItems: 20,
                  items: obj({ reps: { type: "integer", minimum: 0, maximum: 1000 }, weight: { type: "number", minimum: 0, maximum: 5000 }, unit: { type: "string", enum: ["lb", "kg"], default: "lb" } }),
                },
              }, ["exercise", "sets"]),
            },
          }, ["exercises"]),
          example: { name: "Push", block: "gym", exercises: [{ exercise: "Bench Press", sets: [{ reps: 10, weight: 185 }, { reps: 10, weight: 185 }, { reps: 10, weight: 185 }] }] },
        }),
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http", scheme: "bearer", bearerFormat: "lm_live_…",
          description: "A personal key from LifeMap → Settings → Connected assistants. Read-only unless created with \"Allow changes\".",
        },
      },
      schemas: {
        Envelope: {
          type: "object", required: ["summary", "data", "timezone", "local"],
          properties: {
            summary: { type: "string", description: "One or two sentences to read to the user." },
            data: { type: "object", description: "Structured details for this endpoint." },
            timezone: { type: "string", example: "America/Chicago" },
            local: { type: "object", properties: { date: DATE, time: TIME } },
          },
        },
        WriteEnvelope: {
          allOf: [ref("Envelope"), { type: "object", properties: { action_id: { type: ["string", "null"], description: "Entry in Assistant activity (null when nothing changed)." } } }],
        },
        Error: {
          type: "object", required: ["error", "summary"],
          properties: { error: { type: "string" }, summary: { type: "string", description: "What went wrong, in plain English." } },
        },
        Ambiguous: {
          allOf: [ref("Error"), {
            type: "object", required: ["candidates"],
            properties: {
              candidates: {
                type: "array", maxItems: 5, description: "Nearest first. Retry with the chosen `id`.",
                items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, date: { type: ["string", "null"] }, start_time: { type: ["string", "null"] } } },
              },
            },
          }],
        },
      },
    },
  }
}

/** Every (method, path) the router serves — kept in step with ROUTES in index.ts by a test. */
export const DOCUMENTED_ROUTES: [string, string][] = [
  ["get", "/v1/me"], ["get", "/v1/today"], ["get", "/v1/next"], ["get", "/v1/week"],
  ["get", "/v1/goals"], ["get", "/v1/tasks"], ["get", "/v1/metrics"], ["get", "/v1/journal"],
  ["post", "/v1/blocks"], ["patch", "/v1/blocks/{ref}"], ["post", "/v1/blocks/{ref}/complete"], ["post", "/v1/blocks/{ref}/drop"],
  ["post", "/v1/tasks"], ["patch", "/v1/tasks/{ref}"], ["post", "/v1/tasks/{ref}/complete"], ["post", "/v1/tasks/{ref}/drop"],
  ["post", "/v1/track"], ["post", "/v1/goals/{ref}/progress"], ["post", "/v1/journal"], ["post", "/v1/workouts"],
]
