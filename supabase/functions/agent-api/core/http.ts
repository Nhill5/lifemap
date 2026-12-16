// HTTP plumbing for the agent API: the JSON response helper, the error type
// every endpoint throws, and request-body parsing.
//
// Endpoints never build error Responses themselves. They throw HttpError (or
// call bad() for a 400) and the handler in index.ts turns it into
// { error, summary } with the right status code.

export type Json = Record<string, unknown>

export const json = (b: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...extra } })

export class HttpError extends Error {
  constructor(public status: number, message: string, public summary = message, public extra: Json = {}) { super(message) }
}
export const fail = (status: number, error: string, summary = error, extra: Json = {}) => json({ error, summary, ...extra }, status)
export const bad = (msg: string): never => { throw new HttpError(400, msg) }

export const MAX_BODY = 16_384

export async function readBody(req: Request): Promise<Json> {
  const text = await req.text()
  if (text.length > MAX_BODY) bad("body too large (16 KB max)")
  if (!text.trim()) return {}
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { bad("body must be valid JSON") }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) bad("body must be a JSON object")
  return parsed as Json
}
