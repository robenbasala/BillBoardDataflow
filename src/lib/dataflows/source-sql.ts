import sql from "mssql"
import type { ConnectionPool } from "mssql"
import { isValidSqlIdentifier, qualifiedTable } from "./sql-identifiers.js"
import type { ConnectionRow } from "./external-sql.js"
import { withExternalPool } from "./external-sql.js"

export type SourceObject = {
  schemaName: string
  objectName: string
  objectType: "Table" | "View"
}

export type SourceColumn = {
  columnName: string
  dataType: string
  isNullable: boolean
}

const PREVIEW_ROW_LIMIT = 100
const PREVIEW_REQUEST_TIMEOUT_MS = 45_000

function assertObject(schema: string, objectName: string): void {
  if (!isValidSqlIdentifier(schema) || !isValidSqlIdentifier(objectName)) {
    throw new Error("Invalid schema or object name.")
  }
}

async function readColumnNames(
  pool: ConnectionPool,
  schema: string,
  objectName: string
): Promise<string[]> {
  const r = await pool.request()
    .input("schema", sql.NVarChar(128), schema)
    .input("objectName", sql.NVarChar(128), objectName)
    .query<{ COLUMN_NAME: string }>(`
      SELECT COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @objectName
      ORDER BY ORDINAL_POSITION
    `)
  return (r.recordset ?? []).map((row) => String(row.COLUMN_NAME))
}

export async function listSourceObjects(
  conn: ConnectionRow,
  passwordPlain?: string
): Promise<SourceObject[]> {
  return withExternalPool(conn, passwordPlain, async (pool) => {
    const r = await pool.request().query<{
      TABLE_SCHEMA: string
      TABLE_NAME: string
      TABLE_TYPE: string
    }>(`
      SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_TYPE IN (N'BASE TABLE', N'VIEW')
      ORDER BY TABLE_SCHEMA, TABLE_NAME
    `)
    return (r.recordset ?? []).map((row) => ({
      schemaName: String(row.TABLE_SCHEMA),
      objectName: String(row.TABLE_NAME),
      objectType: row.TABLE_TYPE === "VIEW" ? "View" : "Table",
    }))
  })
}

export async function listSourceColumns(
  conn: ConnectionRow,
  schema: string,
  objectName: string,
  passwordPlain?: string
): Promise<SourceColumn[]> {
  assertObject(schema, objectName)
  return withExternalPool(conn, passwordPlain, async (pool) => {
    const r = await pool.request()
      .input("schema", sql.NVarChar(128), schema)
      .input("objectName", sql.NVarChar(128), objectName)
      .query<{
        COLUMN_NAME: string
        DATA_TYPE: string
        IS_NULLABLE: string
      }>(`
        SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @objectName
        ORDER BY ORDINAL_POSITION
      `)
    return (r.recordset ?? []).map((row) => ({
      columnName: String(row.COLUMN_NAME),
      dataType: String(row.DATA_TYPE),
      isNullable: row.IS_NULLABLE === "YES",
    }))
  })
}

export type PreviewResult = {
  columns: string[]
  rows: Record<string, unknown>[]
  totalCount: number | null
  warning?: string
}

export async function previewSourceData(
  conn: ConnectionRow,
  schema: string,
  objectName: string,
  passwordPlain?: string
): Promise<PreviewResult> {
  assertObject(schema, objectName)
  const q = qualifiedTable(schema, objectName)
  return withExternalPool(
    conn,
    passwordPlain,
    async (pool) => {
      const schemaColumns = await readColumnNames(pool, schema, objectName)
      try {
        const r = await pool.request().query(
          `SELECT TOP (${PREVIEW_ROW_LIMIT}) * FROM ${q} WITH (NOLOCK)`
        )
        const rows = (r.recordset ?? []) as Record<string, unknown>[]
        const columns = rows.length > 0 ? Object.keys(rows[0]!) : schemaColumns
        const totalCount = rows.length < PREVIEW_ROW_LIMIT ? rows.length : null
        return { columns, rows, totalCount }
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Preview query failed."
        return {
          columns: schemaColumns,
          rows: [],
          totalCount: null,
          warning: msg,
        }
      }
    },
    { requestTimeoutMs: PREVIEW_REQUEST_TIMEOUT_MS }
  )
}

export async function readAllSourceRows(
  pool: ConnectionPool,
  schema: string,
  objectName: string
): Promise<Record<string, unknown>[]> {
  assertObject(schema, objectName)
  const q = qualifiedTable(schema, objectName)
  const r = await pool.request().query(`SELECT * FROM ${q}`)
  return (r.recordset ?? []) as Record<string, unknown>[]
}
