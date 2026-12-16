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
  opts: { body?: Obj; example?: Obj; byRef?: boolean; bodyOptional?: boolean } = {}) {
  return {
    [method]: {
      operationId, summary, description,
      parameters: opts.byRef ? [REF_PARAM] : [],
      ...(opts.body ? { requestBody: { required: !opts.bodyOptional, content: { "application/json": { schema: opts.body, ...(opts.example ? { example: opts.example } : {}) } } } } : {}),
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

const MACRO_PROPS: Obj = {
  kcal: { type: ["number", "null"], minimum: 0, maximum: 20000 }, protein_g: { type: ["number", "null"], minimum: 0, maximum: 20000 },
  carbs_g: { type: ["number", "null"], minimum: 0, maximum: 20000 }, fat_g: { type: ["number", "null"], minimum: 0, maximum: 20000 },
}
const MEAL_PROPS: Obj = {
  name: { type: "string", minLength: 1, maxLength: 120 }, date: { ...DATE, description: "Defaults to today." },
  time: { ...TIME, type: ["string", "null"], description: "HH:MM, 24-hour; null = anytime." },
  items: { type: ["string", "null"], maxLength: 500, description: "What's in it, e.g. \"200 g chicken, 150 g rice\"." },
  ...MACRO_PROPS,
}
const MEAL_PROPS_EATEN: Obj = { ...MEAL_PROPS, eaten: { type: "boolean", description: "true = food already eaten that wasn't planned." } }

const DAY = { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] }
const SUB_PROPS: Obj = {
  title: { type: "string", minLength: 1, maxLength: 80 },
  type: { type: "string", enum: ["schedule_it", "track_it", "step"], default: "schedule_it", description: "step: a milestone or someday item that never goes on the calendar." },
  goal: { type: ["string", "null"], description: "Goal id or title it serves." },
  bucket: { type: "string", description: "Bucket id or name (uses its chief goal) — give this or goal." },
  days: {
    description: "schedule_it: fixed weekdays — [\"mon\",\"wed\",\"fri\"], [1,3,5] (0 = Sunday), \"weekdays\", \"weekends\" or \"daily\". null = flexible.",
    oneOf: [{ type: "array", items: { oneOf: [DAY, { type: "integer", minimum: 0, maximum: 6 }] }, minItems: 1, maxItems: 7 },
      { type: "string", enum: ["daily", "weekdays", "weekends"] }, { type: "null" }],
  },
  cadence_per_week: { type: ["integer", "null"], minimum: 1, maximum: 21, description: "schedule_it without days: times per week (default 3)." },
  time: { ...TIME, type: ["string", "null"], description: "schedule_it: start time; null = untimed." },
  end_time: TIME,
  duration_min: { type: "integer", minimum: 15, maximum: 720, description: "Instead of end_time; default 60." },
  daily_target: { type: ["number", "null"], minimum: 0, description: "track_it only." },
  target_unit: { type: ["string", "null"], maxLength: 16, description: "track_it only, e.g. cups." },
  target_date: { type: ["string", "null"], format: "date", description: "step only: the \"by\" date (YYYY-MM-DD); null = later." },
  done: { type: "boolean", description: "step only, on edit: true ticks it off, false reopens it." },
}

export const AGENT_GUIDE = [
  "LifeHub is a personal planner: buckets (life areas) hold goals; the day is a list of blocks (timed or untimed to-dos).",
  "",
  "How to use this API well:",
  "- Every response has a short plain-English `summary`. Read it to the user as-is; use `data` for details.",
  "- Times are the user's local `HH:MM` (24-hour) and dates `YYYY-MM-DD` in their timezone (returned as `timezone`).",
  "- Refer to things by name: `/v1/blocks/workout/complete` works. If several match you get 409 with `candidates` — ask the user which one, then retry with that candidate's `id`.",
  "- For \"what should I do now?\" call GET /v1/next.",
  "- Writes need a key created with \"Allow changes\" (otherwise 403). Every change is listed in the app under Settings → Assistant activity, where block and to-do changes can be undone.",
  "- There is no delete. To remove something, drop it (or archive a bucket).",
  "- Buckets, goals and sub-goals shape the user's whole plan — say what you're about to create or change and get a yes first (e.g. \"I'll add a 6am Run on Mon, Wed and Fri to your fitness goal — OK?\").",
  "- A recurring sub-goal fills the next 8 weeks of the calendar with blocks; editing it rebuilds them.",
].join("\n")

export function openapi(serverUrl: string): Obj {
  return {
    openapi: "3.1.0",
    info: { title: "LifeHub Agent API", version: "1.0.0", description: AGENT_GUIDE },
    servers: [{ url: serverUrl }],
    security: [{ bearerAuth: [] }],
    paths: {
      "/v1/me": read("getMe", "Who and when", "The user's timezone, local date and time, wake/sleep times and accountability dial."),
      "/v1/today": read("getToday", "The day's plan",
        "Blocks for a day (timed by start, then untimed to-dos), whether the plan is committed, done/remaining/overdue counts, yesterday's leftovers and tasks due.", [DATE_PARAM]),
      "/v1/today/commit": write("post", "commitDay", "Commit the day's plan",
        "Lock in a day's plan, like the Commit button in the app: adds the day's fixed-day recurring blocks that aren't on it yet, then marks it committed. Consistency only counts committed days. Defaults to today; date may be yesterday (for a run just after midnight) up to 7 days ahead. Already committed → 200, nothing changes. Not undoable.",
        { body: obj({ date: DATE }), bodyOptional: true, example: { date: "2026-12-15" } }),
      "/v1/next": read("getNext", "What to do right now",
        "The current block, the next block, and one suggestion with a one-sentence reason. Use this for \"what should I be doing?\"."),
      "/v1/week": read("getWeek", "The week at a glance",
        "Monday–Sunday blocks per day and each recurring sub-goal's weekly cadence (scheduled/done vs target).", [DATE_PARAM]),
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
      "/v1/buckets": write("post", "addBucket", "Create a bucket",
        "Create a life area. A life holds at most 5 buckets (6 on accounts allowed a sixth, which opens the teal slot), each with its own colour slot; asking for a taken slot uses the first free one. Optionally give its first goal, which becomes the chief goal. 409 when the account is full.",
        {
          body: obj({
            name: { type: "string", minLength: 1, maxLength: 60 },
            slot: { type: "string", enum: ["school", "work", "fitness", "looks", "hobby", "teal"], description: "Colour slot; defaults to the first free one." },
            goal: obj({
            title: { type: "string", minLength: 1, maxLength: 120 },
            target_value: { type: ["number", "null"] }, baseline_value: { type: ["number", "null"] },
            target_unit: { type: ["string", "null"], maxLength: 16, description: "e.g. lb, books, %" },
            deadline: { ...DATE, type: ["string", "null"] },
          }, ["title"]),
          }),
          example: { name: "Reading", slot: "hobby", goal: { title: "Read 12 books", target_value: 12, baseline_value: 0, target_unit: "books", deadline: "2026-12-31" } },
        }),
      "/v1/buckets/{ref}": write("patch", "renameBucket", "Rename a bucket", "Rename a bucket.",
        { byRef: true, body: obj({ name: { type: "string", minLength: 1, maxLength: 60 } }, ["name"]), example: { name: "Career" } }),
      "/v1/buckets/{ref}/archive": write("post", "archiveBucket", "Archive a bucket",
        "Retire a bucket: it leaves the app and its upcoming recurring blocks are cleared. Its history stays. Undo in the app brings it back.", { byRef: true }),

      "/v1/goals": {
        ...read("getGoals", "Goals and progress",
          "Buckets → active goals (chief first) with current value, target, deadline and pace → sub-goals with this week's progress."),
        ...write("post", "addGoal", "Add a goal",
          "Add a goal to a bucket. The bucket's first goal becomes its chief goal; make_chief makes this one the chief instead. LifeHub suggests at most 3 goals per bucket.",
          {
            body: obj({ bucket: { type: "string", description: "Bucket id or name." }, ...({
            title: { type: "string", minLength: 1, maxLength: 120 },
            target_value: { type: ["number", "null"] }, baseline_value: { type: ["number", "null"] },
            target_unit: { type: ["string", "null"], maxLength: 16, description: "e.g. lb, books, %" },
            deadline: { ...DATE, type: ["string", "null"] },
          }), make_chief: { type: "boolean" } }, ["bucket", "title"]),
            example: { bucket: "Fitness", title: "Bench 225", target_value: 225, baseline_value: 185, target_unit: "lb", deadline: "2027-03-31" },
          }),
      },
      "/v1/goals/{ref}": write("patch", "editGoal", "Edit a goal",
        "Change a goal's title, target, baseline, unit or deadline, and/or make it its bucket's chief goal (make_chief: true).",
        { byRef: true, body: obj({ ...({
            title: { type: "string", minLength: 1, maxLength: 120 },
            target_value: { type: ["number", "null"] }, baseline_value: { type: ["number", "null"] },
            target_unit: { type: ["string", "null"], maxLength: 16, description: "e.g. lb, books, %" },
            deadline: { ...DATE, type: ["string", "null"] },
          }), make_chief: { type: "boolean", enum: [true] } }), example: { deadline: "2027-01-31" } }),
      "/v1/goals/{ref}/drop": write("post", "dropGoal", "Drop a goal",
        "Abandon a goal. Its sub-goals stay but are unlinked; if it was the chief, the next-oldest goal becomes chief.", { byRef: true }),

      "/v1/sub-goals": write("post", "addSubGoal", "Add a sub-goal",
        "Add a habit or step under a goal. schedule_it: fixed days (and optional time) put blocks on the calendar for the next 8 weeks; no days means a flexible cadence_per_week. track_it: a daily_target logged with /v1/track. step: a milestone or someday item with an optional target_date; never on the calendar. Defaults to the bucket's chief goal when only bucket is given.",
        {
          body: obj(SUB_PROPS, ["title"]),
          example: { title: "Run", goal: "Run a 5K", days: ["mon", "wed", "fri"], time: "06:00", duration_min: 45 },
        }),
      "/v1/sub-goals/{ref}": write("patch", "editSubGoal", "Edit a sub-goal",
        "Change a sub-goal; its upcoming calendar blocks are rebuilt to match (done ones are kept). days: null makes it flexible; time: null makes it untimed.",
        { byRef: true, body: obj(Object.fromEntries(Object.entries(SUB_PROPS).filter(([k]) => k !== "bucket"))), example: { time: "07:00" } }),
      "/v1/sub-goals/{ref}/drop": write("post", "dropSubGoal", "Drop a sub-goal",
        "Abandon a sub-goal and clear its upcoming calendar blocks (history stays).", { byRef: true }),
      "/v1/sub-goals/{ref}/complete": write("post", "completeStep", "Tick off a step",
        "Mark a step (type: step) done. To reopen it, edit it with done: false.", { byRef: true }),
      "/v1/nutrition": read("getNutrition", "A day of food",
        "The diet phase that applies on the date (targets: kcal, protein_g, carbs_g, fat_g, water_ml), the day's meals (planned / eaten / skipped), what's been eaten so far, and water.",
        [DATE_PARAM]),
      "/v1/nutrition/plan": write("post", "setNutritionPlan", "Set the diet phase",
        "Start a diet phase with daily targets. The phase before it ends the day before start_date (past days keep their old targets); a phase with the same start_date is replaced. Targets are optional.",
        {
          body: obj({
            name: { type: "string", minLength: 1, maxLength: 80 }, start_date: { ...DATE, description: "Defaults to today." },
            end_date: { ...DATE, type: ["string", "null"], description: "null = open-ended." },
            ...MACRO_PROPS, water_ml: { type: ["number", "null"], minimum: 0 },
            bucket: { type: ["string", "null"], description: "Bucket id or name, a label only." },
          }, ["name"]),
          example: { name: "Lean cut · phase 2", start_date: "2026-11-22", end_date: "2027-01-16", kcal: 2300, protein_g: 190, carbs_g: 240, fat_g: 65, water_ml: 3000 },
        }),
      "/v1/meals": write("post", "addMeals", "Plan meals or log food",
        "Plan one meal, or a day or week at once with { meals: [...] } (up to 50). Planned meals wait for the user to tap Ate it or Skip. replace: true first removes the still-planned meals on the dates sent (eaten and skipped ones are kept). For food already eaten that wasn't planned, send eaten: true.",
        {
          body: { oneOf: [obj(MEAL_PROPS_EATEN, ["name"]), obj({ meals: { type: "array", minItems: 1, maxItems: 50, items: obj(MEAL_PROPS_EATEN, ["name"]) }, replace: { type: "boolean", default: false } }, ["meals"])] },
          example: { replace: true, meals: [
            { date: "2026-12-16", time: "07:45", name: "Oats + whey", items: "80 g oats, 1 scoop whey, berries", kcal: 540, protein_g: 42, carbs_g: 70, fat_g: 12 },
            { date: "2026-12-16", time: "12:30", name: "Chicken rice bowl", kcal: 640, protein_g: 52, carbs_g: 75, fat_g: 14 },
          ] },
        }),
      "/v1/meals/{ref}": write("patch", "editMeal", "Edit a meal",
        "Change a meal's name, date, time, items or macros. Refer to it by id or name (meals within a week either side of today).",
        { byRef: true, body: obj(MEAL_PROPS), example: { time: "13:00", kcal: 600 } }),
      "/v1/meals/{ref}/eaten": write("post", "mealEaten", "Mark a meal eaten", "Same as the user tapping Ate it.", { byRef: true }),
      "/v1/meals/{ref}/skipped": write("post", "mealSkipped", "Mark a meal skipped", "Same as the user tapping Skip.", { byRef: true }),
      "/v1/meals/{ref}/drop": write("post", "dropMeal", "Remove a meal", "Take a meal off the plan (kept in history, hidden everywhere).", { byRef: true }),
      "/v1/water": write("post", "logWater", "Log water",
        "Add water to a day's total, in ml or cups (1 cup = 240 ml). A negative amount corrects a mistake; the total never goes below 0.",
        { body: obj({ ml: { type: "number", minimum: -5000, maximum: 5000 }, cups: { type: "number", minimum: -20, maximum: 20 }, date: DATE }), example: { ml: 500 } }),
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
          description: "A personal key from LifeHub → Settings → Connected assistants. Read-only unless created with \"Allow changes\".",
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
  ["post", "/v1/today/commit"],
  ["post", "/v1/blocks"], ["patch", "/v1/blocks/{ref}"], ["post", "/v1/blocks/{ref}/complete"], ["post", "/v1/blocks/{ref}/drop"],
  ["post", "/v1/tasks"], ["patch", "/v1/tasks/{ref}"], ["post", "/v1/tasks/{ref}/complete"], ["post", "/v1/tasks/{ref}/drop"],
  ["post", "/v1/track"], ["post", "/v1/goals/{ref}/progress"], ["post", "/v1/journal"], ["post", "/v1/workouts"],
  ["post", "/v1/buckets"], ["patch", "/v1/buckets/{ref}"], ["post", "/v1/buckets/{ref}/archive"],
  ["post", "/v1/goals"], ["patch", "/v1/goals/{ref}"], ["post", "/v1/goals/{ref}/drop"],
  ["post", "/v1/sub-goals"], ["patch", "/v1/sub-goals/{ref}"], ["post", "/v1/sub-goals/{ref}/drop"], ["post", "/v1/sub-goals/{ref}/complete"],
  ["get", "/v1/nutrition"], ["post", "/v1/nutrition/plan"], ["post", "/v1/meals"], ["patch", "/v1/meals/{ref}"],
  ["post", "/v1/meals/{ref}/eaten"], ["post", "/v1/meals/{ref}/skipped"], ["post", "/v1/meals/{ref}/drop"], ["post", "/v1/water"],
]
