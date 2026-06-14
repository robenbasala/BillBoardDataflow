import type { ColumnMappingRow } from "./types.js"

export function isBlankValue(v: unknown): boolean {
  if (v === null || v === undefined) return true
  if (typeof v === "string" && v.trim() === "") return true
  return false
}

export function applyTransform(
  raw: unknown,
  rule: ColumnMappingRow["transformRule"],
  defaultValue: string | null
): unknown {
  if (rule === "skip_blank_overwrite" && isBlankValue(raw)) {
    return undefined
  }
  if (isBlankValue(raw)) {
    if (rule === "blank_to_default" || rule === "static_default") {
      return defaultValue ?? null
    }
    return null
  }

  let v: unknown = raw
  if (rule === "trim" && typeof v === "string") v = v.trim()
  if (rule === "uppercase" && typeof v === "string") v = v.toUpperCase()
  if (rule === "lowercase" && typeof v === "string") v = v.toLowerCase()

  if (rule === "number") {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }

  if (rule === "date") {
    if (v instanceof Date) return v
    const d = new Date(String(v))
    return Number.isNaN(d.getTime()) ? null : d
  }

  if (rule === "boolean") {
    const s = String(v).toLowerCase().trim()
    if (["true", "1", "yes", "y"].includes(s)) return true
    if (["false", "0", "no", "n"].includes(s)) return false
    return null
  }

  if (rule === "static_default" && isBlankValue(v)) {
    return defaultValue ?? null
  }

  return v
}
