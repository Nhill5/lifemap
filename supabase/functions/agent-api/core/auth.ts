// API-key authentication and rate limiting.
//
// Keys look like lm_live_<43 chars> and are created in the app under
// Settings > Connected assistants. Only sha256(key) is stored
// (20261206_agent_api_keys.sql), so a request's key is hashed and looked up.
// The lm_live_ prefix predates the LifeHub rename and is kept so existing keys
// keep working.

import { svc } from "./db.ts"

export const KEY_RE = /^lm_live_[A-Za-z0-9_-]{43}$/
export const RATE_PER_MIN = 60

export interface Caller { keyId: string; uid: string; scopes: string[]; retryAfter: number }

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("")
}

/**
 * One atomic DB call (agent_api_authenticate, 20261207 migration): resolve an
 * unrevoked key by hash, stamp last_used_at, and count the request against a
 * 60-second window kept on the key row. The window lives in Postgres, not in
 * this isolate, so a burst spread across isolates is still limited.
 */
export async function authenticate(req: Request): Promise<Caller | null> {
  const key = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim()
  if (!KEY_RE.test(key)) return null
  const { data, error } = await svc.rpc("agent_api_authenticate", { p_hash: await sha256Hex(key), p_limit: RATE_PER_MIN })
  if (error) { console.error("agent-api auth", error.message); return null }
  const row = (data as { key_id: string; user_id: string; scopes: string[] | null; retry_after: number }[] | null)?.[0]
  if (!row) return null
  return { keyId: row.key_id, uid: row.user_id, scopes: row.scopes ?? [], retryAfter: row.retry_after }
}
