const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/

export function isValidSqlIdentifier(name: string): boolean {
  const t = name.trim()
  return t.length > 0 && t.length <= 128 && IDENT_RE.test(t)
}

export function bracketQuoteIdent(name: string): string {
  const t = name.trim()
  if (!isValidSqlIdentifier(t)) {
    throw new Error(`Invalid SQL identifier: ${name}`)
  }
  return `[${t.replace(/]/g, "]]")}]`
}

export function qualifiedTable(schema: string, objectName: string): string {
  return `${bracketQuoteIdent(schema)}.${bracketQuoteIdent(objectName)}`
}
