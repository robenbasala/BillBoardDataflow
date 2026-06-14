export function formatSqlError(err: unknown): string {
  if (!(err instanceof Error)) return "Dataflow run failed."
  const req = err as Error & {
    precedingErrors?: Array<{ message?: string }>
    originalError?: { message?: string; errors?: Array<{ message?: string }> }
  }
  if (req.message?.trim()) return req.message.trim()
  const fromPreceding = req.precedingErrors
    ?.map((e) => e.message?.trim())
    .filter(Boolean)
  if (fromPreceding?.length) return fromPreceding.join("; ")
  const agg = req.originalError as { errors?: Array<{ message?: string }> } | undefined
  const fromAgg = agg?.errors?.map((e) => e.message?.trim()).filter(Boolean)
  if (fromAgg?.length) return fromAgg.join("; ")
  if (req.originalError?.message?.trim()) return req.originalError.message.trim()
  return "Dataflow run failed."
}
