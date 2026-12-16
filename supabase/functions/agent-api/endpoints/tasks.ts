// To-do writes: add, edit, complete and drop a task. A to-do is a task row plus
// an untimed block on its due date, the same pair the app creates. Undoable.

import { own, rows, insertOwn, updateOwn, record, type Row, type Change } from "../core/db.ts"
import { bad, type Json } from "../core/http.ts"
import { allow, need, optText, optDate, optBool, dayLabel, type Ctx } from "../core/context.ts"
import { BLOCK_SNAP, TASK_SNAP, apiBlock } from "../core/queries.ts"
import { resolveBucket, resolveTask } from "../core/resolve.ts"
import { checkText } from "../next.ts"

/** A to-do the way the app makes one: a task plus an untimed block on its day. */
export async function createTask(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "due_date", "bucket", "is_major"])
  need(checkText(b.title, "title", 1, 200))
  const title = (b.title as string).trim()
  const due = optDate(b, "due_date") ?? ctx.today
  const bucket = await resolveBucket(ctx, b.bucket)
  const isMajor = optBool(b, "is_major") ?? false

  const task = await insertOwn(ctx, "tasks",
    { bucket_id: bucket?.id ?? null, title, status: "todo", rollover_count: 0, is_major: isMajor, due_date: due }, TASK_SNAP)
  const block = await insertOwn(ctx, "blocks",
    { title, date: due, start_time: null, end_time: null, source: bucket ? "task" : "external", task_id: task.id, status: "planned" },
    BLOCK_SNAP)
  const summary = `Added ${isMajor ? "major " : ""}to-do ${title} for ${dayLabel(ctx, due)}${bucket ? ` in ${bucket.name}` : ""}.`
  const action_id = await record(ctx, {
    summary, table: "tasks", id: task.id, undoable: true,
    changes: [{ table: "tasks", id: task.id, before: null, after: task }, { table: "blocks", id: block.id, before: null, after: block }],
  })
  return { summary, data: { task, block: apiBlock(block) }, action_id }
}

export async function patchTask(ctx: Ctx) {
  const b = ctx.body
  allow(b, ["title", "due_date", "is_major", "bucket"])
  if (!Object.keys(b).length) bad("send at least one of: title, due_date, is_major, bucket")
  const task = await resolveTask(ctx, ctx.ref!)
  const patch: Json = {}
  const title = optText(b, "title", 1, 200)
  if (title !== undefined && title !== task.title) patch.title = title
  const due = optDate(b, "due_date")
  if (due !== undefined && due !== task.due_date) patch.due_date = due
  const major = optBool(b, "is_major")
  if (major !== undefined && major !== task.is_major) patch.is_major = major
  const bucket = await resolveBucket(ctx, b.bucket)
  if (bucket !== undefined && (bucket?.id ?? null) !== task.bucket_id) patch.bucket_id = bucket?.id ?? null
  if (!Object.keys(patch).length) return { summary: `${task.title} is already like that — nothing to change.`, data: { task }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "tasks", task.id, patch, TASK_SNAP)
  changes.push({ table: "tasks", id: task.id, before: task, after })

  // Keep its blocks in step: the title everywhere; the day for planned
  // to-dos still sitting on the old due date; the source with the bucket.
  const blocks = rows<Row>(await own(ctx.uid, "blocks", BLOCK_SNAP).eq("task_id", task.id).neq("status", "dropped"))
  for (const blk of blocks) {
    const bp: Json = {}
    if (patch.title) bp.title = patch.title
    if (patch.due_date && blk.status === "planned" && blk.date === task.due_date) bp.date = patch.due_date
    if ("bucket_id" in patch) bp.source = patch.bucket_id ? "task" : "external"
    if (!Object.keys(bp).length) continue
    const bAfter = await updateOwn(ctx, "blocks", blk.id, bp, BLOCK_SNAP)
    changes.push({ table: "blocks", id: blk.id, before: blk, after: bAfter })
  }
  const summary = patch.due_date ? `Moved ${after.title} to ${dayLabel(ctx, after.due_date as string)}.`
    : patch.title ? `Renamed ${task.title} to ${after.title}.` : `Updated ${after.title}.`
  const action_id = await record(ctx, { summary, table: "tasks", id: task.id, changes, undoable: true })
  return { summary, data: { task: after }, action_id }
}

/** Done lives on blocks in the app, so completing a task also completes its planned blocks. */
export async function taskStatus(ctx: Ctx, to: "done" | "dropped") {
  allow(ctx.body, [])
  const task = await resolveTask(ctx, ctx.ref!)
  if (task.status === to) return { summary: `${task.title} is already ${to}.`, data: { task }, action_id: null }

  const changes: Change[] = []
  const after = await updateOwn(ctx, "tasks", task.id,
    to === "done" ? { status: "done", completed_at: new Date().toISOString() } : { status: "dropped" }, TASK_SNAP)
  changes.push({ table: "tasks", id: task.id, before: task, after })
  const blocks = rows<Row>(await own(ctx.uid, "blocks", BLOCK_SNAP).eq("task_id", task.id).eq("status", "planned"))
  for (const blk of blocks) {
    const bAfter = await updateOwn(ctx, "blocks", blk.id, { status: to }, BLOCK_SNAP)
    changes.push({ table: "blocks", id: blk.id, before: blk, after: bAfter })
  }
  const summary = to === "done" ? `Done: ${task.title}.` : `Dropped ${task.title}.`
  const action_id = await record(ctx, { summary, table: "tasks", id: task.id, changes, undoable: true })
  return { summary, data: { task: after }, action_id }
}
