// Block writes: add, move/edit, complete and drop a calendar block.
// Mirrors useBlocks in the app. All of these are undoable from Assistant activity.

import { insertOwn, updateOwn, record, type Change } from "../core/db.ts"
import { bad, type Json } from "../core/http.ts"
import { allow, need, optText, optDate, optBool, dayLabel, timeRange, type Ctx } from "../core/context.ts"
import { BLOCK_SNAP, TASK_SNAP, CALENDAR_SUB_TYPES, apiBlock } from "../core/queries.ts"
import { resolveBlock, resolveBucket, resolveSubGoal, resolveTask } from "../core/resolve.ts"
import { checkText, checkTime, hhmm, toMin, trimTime, UUID_RE } from "../next.ts"

/** Mirrors useBlocks.addBlock: a task row only when there's a bucket or it's major. */
export async function createBlock(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "date", "start_time", "end_time", "description", "bucket", "is_major", "task_id", "sub_goal_id"])
  need(checkText(b.title, "title", 1, 200))
  const title = (b.title as string).trim()
  const date = optDate(b, "date") ?? ctx.today
  const description = b.description == null ? null : optText(b, "description", 0, 2000) || null
  const isMajor = optBool(b, "is_major") ?? false

  let start: string | null = null, end: string | null = null
  if (b.start_time != null) { need(checkTime(b.start_time, "start_time")); start = b.start_time as string }
  if (b.end_time != null) {
    need(checkTime(b.end_time, "end_time")); end = b.end_time as string
    if (!start) bad("end_time needs a start_time")
  }
  if (start && !end) {
    if (toMin(start) + 60 > 1439) bad("a block starting then would run past midnight — give an end_time")
    end = hhmm(toMin(start) + 60)
  }
  if (start && end && toMin(end) <= toMin(start)) bad("end_time must be after start_time")

  const changes: Change[] = []
  let source = "external"
  let taskId: string | null = null
  let subGoalId: string | null = null

  if (b.sub_goal_id != null) {
    if (b.task_id != null || b.bucket != null) bad("a sub-goal block takes its bucket from the sub-goal — leave out task_id and bucket")
    subGoalId = (await resolveSubGoal(ctx, b.sub_goal_id, CALENDAR_SUB_TYPES)).id
    source = "sub_goal"
  } else if (b.task_id != null) {
    if (typeof b.task_id !== "string" || !UUID_RE.test(b.task_id)) bad("task_id must be a task id")
    const task = await resolveTask(ctx, b.task_id as string)
    taskId = task.id
    source = task.bucket_id ? "task" : "external"
  } else {
    const bucket = await resolveBucket(ctx, b.bucket)
    if (bucket || isMajor) {
      const task = await insertOwn(ctx, "tasks",
        { bucket_id: bucket?.id ?? null, title, status: "todo", rollover_count: 0, is_major: isMajor }, TASK_SNAP)
      changes.push({ table: "tasks", id: task.id, before: null, after: task })
      taskId = task.id
    }
    source = bucket ? "task" : "external"
  }

  const block = await insertOwn(ctx, "blocks",
    { title, description, date, start_time: start, end_time: end, source, task_id: taskId, sub_goal_id: subGoalId, status: "planned" },
    BLOCK_SNAP)
  changes.push({ table: "blocks", id: block.id, before: null, after: block })

  const summary = `Added ${title} ${timeRange(start, end)} ${dayLabel(ctx, date)}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: block.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(block) }, action_id }
}

/** Mirrors useBlocks.editBlock / moveBlock: a new start keeps the duration. */
export async function patchBlock(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "description", "date", "start_time", "end_time"])
  if (!Object.keys(b).length) bad("send at least one of: title, description, date, start_time, end_time")
  const blk = await resolveBlock(ctx, ctx.ref!)
  const patch: Json = {}

  const title = optText(b, "title", 1, 200)
  if (title !== undefined && title !== blk.title) patch.title = title
  if (b.description !== undefined) {
    const d = b.description === null ? null : (optText(b, "description", 0, 2000) || null)
    if (d !== blk.description) patch.description = d
  }
  const date = optDate(b, "date")
  if (date !== undefined && date !== blk.date) patch.date = date

  const curStart = blk.start_time as string | null, curEnd = blk.end_time as string | null
  if (b.start_time !== undefined || b.end_time !== undefined) {
    let start = curStart ? trimTime(curStart) : null
    let end = curEnd ? trimTime(curEnd) : null
    if (b.start_time === null || b.end_time === null) {
      if (!(b.start_time === null && (b.end_time === null || b.end_time === undefined))) bad("to make a block untimed, set start_time to null")
      start = null; end = null
    } else {
      if (b.start_time !== undefined) {
        need(checkTime(b.start_time, "start_time"))
        const dur = curStart && curEnd ? Math.max(15, toMin(curEnd) - toMin(curStart)) : 60
        start = b.start_time as string
        if (b.end_time === undefined) {
          if (toMin(start) + dur > 1439) bad("moving it there would run past midnight — give an end_time")
          end = hhmm(toMin(start) + dur)
        }
      }
      if (b.end_time !== undefined) {
        need(checkTime(b.end_time, "end_time"))
        if (!start) bad("end_time needs a start_time")
        end = b.end_time as string
      }
      if (toMin(end!) <= toMin(start!)) bad("end_time must be after start_time")
    }
    const same = (a: string | null, c: string | null) => (a == null && c == null) || (a != null && c != null && toMin(a) === toMin(c))
    if (!same(start, curStart) || !same(end, curEnd)) { patch.start_time = start; patch.end_time = end }
  }

  if (!Object.keys(patch).length) return { summary: `${blk.title} is already like that — nothing to change.`, data: { block: apiBlock(blk) }, action_id: null }

  const changes: Change[] = []
  if (patch.title && blk.task_id) {
    const task = await resolveTask(ctx, blk.task_id as string)
    const after = await updateOwn(ctx, "tasks", task.id, { title: patch.title }, TASK_SNAP)
    changes.push({ table: "tasks", id: task.id, before: task, after })
  }
  const after = await updateOwn(ctx, "blocks", blk.id, patch, BLOCK_SNAP)
  changes.push({ table: "blocks", id: blk.id, before: blk, after })

  const moved = "date" in patch || "start_time" in patch
  const summary = moved
    ? `Moved ${after.title} to ${timeRange(after.start_time as string | null, after.end_time as string | null)} ${dayLabel(ctx, after.date as string)}.`
    : patch.title ? `Renamed ${blk.title} to ${after.title}.` : `Updated ${after.title}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: blk.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(after) }, action_id }
}

/** Mirrors setStatus (done) and dropBlock (drops the task too). */
export async function blockStatus(ctx: Ctx, to: "done" | "dropped") {
  allow(ctx.body, [])
  const blk = await resolveBlock(ctx, ctx.ref!)
  if (blk.status === to) return { summary: `${blk.title} is already ${to}.`, data: { block: apiBlock(blk) }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "blocks", blk.id, { status: to }, BLOCK_SNAP)
  changes.push({ table: "blocks", id: blk.id, before: blk, after })
  if (to === "dropped" && blk.task_id) {
    const task = await resolveTask(ctx, blk.task_id as string)
    if (task.status !== "dropped") {
      const tAfter = await updateOwn(ctx, "tasks", task.id, { status: "dropped" }, TASK_SNAP)
      changes.push({ table: "tasks", id: task.id, before: task, after: tAfter })
    }
  }
  const summary = to === "done" ? `Marked ${blk.title} done.` : `Dropped ${blk.title}.`
  const action_id = await record(ctx, { summary, table: "blocks", id: blk.id, changes, undoable: true })
  return { summary, data: { block: apiBlock(after) }, action_id }
}
