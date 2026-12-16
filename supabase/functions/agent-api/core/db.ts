// Database access, and the tenant-isolation rules that make it safe.
//
// The agent API runs on the SERVICE-ROLE client, which bypasses Row Level
// Security. So isolation is enforced here, in code:
//   own()       every read is pinned to the caller's user_id
//   insertOwn() every insert has user_id forced to the caller
//   updateOwn() every update is filtered by id AND the caller's user_id
//   deleteOwn() every delete is filtered by the caller's user_id
//   mine()      embedded rows (a block's bucket) are re-checked before use
// Any id a request names is resolved through own() first (see resolve.ts),
// so another user's id simply comes back "not found".
//
// record() writes the Assistant activity log (agent_actions), which the app
// shows under Settings and which undo_agent_action() replays.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import type { Json } from "./http.ts"
import type { Ctx } from "./context.ts"

export const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!
export const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
export const svc = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { persistSession: false } })

/** The ONLY way to read user data: every query is pinned to the caller. */
export function own(uid: string, table: string, cols: string, ownerCol = "user_id") {
  return svc.from(table).select(cols).eq(ownerCol, uid)
}

/** Throw on a Supabase error instead of silently returning partial data. */
export function rows<T = Json>(res: { data: unknown; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(res.error.message)
  return (res.data ?? []) as T[]
}

export type Bucket = { id: string; name: string; color: string; user_id: string } | null

/** An embedded bucket, only if it's really the caller's (FKs don't check owner). */
export function mine(uid: string, b: Bucket): Bucket {
  return b && b.user_id === uid ? b : null
}

export type Row = Json & { id: string }
export interface Change { table: string; id: string; before: Json | null; after: Json }

/** Write to the activity log. Every write lands here, undoable or not. */
export async function record(ctx: Ctx, a: { summary: string; table: string; id: string; changes: Change[]; undoable: boolean }): Promise<string | null> {
  const { data, error } = await svc.from("agent_actions").insert({
    user_id: ctx.uid, api_key_id: ctx.keyId, method: ctx.method, path: ctx.path,
    summary: a.summary, target_table: a.table, target_id: a.id, changes: a.changes, undoable: a.undoable,
  }).select("id").single()
  if (error) { console.error("agent-api ledger", error.message); return null }
  return data.id
}

/** Insert one row for the caller and return its snapshot. */
export async function insertOwn(ctx: Ctx, table: string, row: Json, snap: string): Promise<Row> {
  const { data, error } = await svc.from(table).insert({ ...row, user_id: ctx.uid }).select(snap).single()
  if (error) throw new Error(error.message)
  return data as unknown as Row
}

/** Update one of the caller's rows and return its new snapshot. */
export async function updateOwn(ctx: Ctx, table: string, id: string, patch: Json, snap: string): Promise<Row> {
  const { data, error } = await svc.from(table).update(patch).eq("id", id).eq("user_id", ctx.uid).select(snap).single()
  if (error) throw new Error(error.message)
  return data as unknown as Row
}

/** Delete the caller's rows matching `where` and return them whole, for the log (and Undo's re-insert). */
export async function deleteOwn(ctx: Ctx, table: string, where: (q: ReturnType<typeof svc.from>) => unknown): Promise<Row[]> {
  // deno-lint-ignore no-explicit-any
  const q: any = where(svc.from(table).delete().eq("user_id", ctx.uid) as any)
  const { data, error } = await q.select("*")
  if (error) throw new Error(error.message)
  return (data ?? []) as Row[]
}
