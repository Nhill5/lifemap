// The per-request context (who is calling, their timezone and "today") plus
// small helpers every endpoint shares: query-param parsing, body validation
// (allow / need / opt*), and the plain-English labels used in summaries
// ("today", "6pm-7pm").

import { checkDate, checkText, fmt12, isIsoDate, isoAdd, toMin, weekdayOf } from "../next.ts"
import { bad, HttpError, type Json } from "./http.ts"

export interface Ctx {
  uid: string
  keyId: string
  tz: string
  today: string
  nowMin: number
  profile: Json
  params: URLSearchParams
  method: string
  path: string
  ref: string | null     // the :id segment, decoded (UUID or match text)
  body: Json             // parsed JSON body for POST/PATCH, {} for GET
}

export function dateParam(ctx: Ctx): string {
  const d = ctx.params.get("date")
  if (d == null || d === "") return ctx.today
  if (!isIsoDate(d)) throw new HttpError(400, "date must be YYYY-MM-DD")
  return d
}

export function daysParam(ctx: Ctx, def = 7): number {
  const raw = ctx.params.get("days")
  if (raw == null || raw === "") return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new HttpError(400, "days must be a whole number from 1 to 90")
  return n
}

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`
export const dayName = (iso: string) =>
  ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekdayOf(iso)]

/** Only the listed fields may appear — an unknown one is a mistake worth naming. */
export function allow(body: Json, fields: string[]) {
  for (const k of Object.keys(body)) if (!fields.includes(k)) bad(`unknown field "${k}" (allowed: ${fields.join(", ")})`)
}
export const need = (err: string | null) => { if (err) bad(err) }
export const optText = (body: Json, f: string, min: number, max: number) => {
  if (body[f] === undefined) return undefined
  need(checkText(body[f], f, min, max))
  return (body[f] as string).trim()
}
export const optDate = (body: Json, f: string) => {
  if (body[f] === undefined) return undefined
  need(checkDate(body[f], f))
  return body[f] as string
}
export const optBool = (body: Json, f: string) => {
  if (body[f] === undefined) return undefined
  if (typeof body[f] !== "boolean") bad(`${f} must be true or false`)
  return body[f] as boolean
}

export function dayLabel(ctx: Ctx, date: string): string {
  if (date === ctx.today) return "today"
  if (date === isoAdd(ctx.today, 1)) return "tomorrow"
  if (date === isoAdd(ctx.today, -1)) return "yesterday"
  return `${dayName(date)} ${date}`
}
export function timeRange(start: string | null, end: string | null): string {
  if (!start) return "anytime"
  return end ? `${fmt12(toMin(start))}–${fmt12(toMin(end))}` : fmt12(toMin(start))
}
