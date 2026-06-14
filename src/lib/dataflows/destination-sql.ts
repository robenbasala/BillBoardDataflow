import sql from "mssql"
import type { ConnectionPool } from "mssql"
import { isValidSqlIdentifier } from "./sql-identifiers.js"
import type { ConnectionRow } from "./external-sql.js"
import { withExternalPool } from "./external-sql.js"

export type DestinationColumn = {
  columnName: string
  sqlDataType: string
  isNullable: boolean
  isIdentity: boolean
  isComputed: boolean
}

function mapSqlTypeToFieldDataType(sqlType: string): string {
  const t = sqlType.toLowerCase()
  if (t.includes("date") || t.includes("time")) return "date"
  if (t.includes("bit")) return "boolean"
  if (["int", "bigint", "smallint", "tinyint", "decimal", "numeric", "float", "real", "money"].some((x) => t.includes(x)))
    return "number"
  return "text"
}

function assertObject(schema: string, objectName: string): void {
  if (!isValidSqlIdentifier(schema) || !isValidSqlIdentifier(objectName)) {
    throw new Error("Invalid schema or object name.")
  }
}

export async function listDestinationColumns(
  conn: ConnectionRow,
  schema: string,
  tableName: string,
  passwordPlain?: string
): Promise<DestinationColumn[]> {
  assertObject(schema, tableName)
  return withExternalPool(conn, passwordPlain, async (pool) => {
    const r = await pool.request()
      .input("schema", sql.NVarChar(128), schema)
      .input("tableName", sql.NVarChar(128), tableName)
      .query<{
        ColumnName: string
        DataType: string
        IsNullable: string
        IsIdentity: boolean | number
        IsComputed: boolean | number
      }>(`
        SELECT
          c.COLUMN_NAME AS ColumnName,
          c.DATA_TYPE AS DataType,
          c.IS_NULLABLE AS IsNullable,
          COLUMNPROPERTY(OBJECT_ID(QUOTENAME(@schema) + N'.' + QUOTENAME(@tableName)), c.COLUMN_NAME, 'IsIdentity') AS IsIdentity,
          COLUMNPROPERTY(OBJECT_ID(QUOTENAME(@schema) + N'.' + QUOTENAME(@tableName)), c.COLUMN_NAME, 'IsComputed') AS IsComputed
        FROM INFORMATION_SCHEMA.COLUMNS c
        WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @tableName
        ORDER BY c.ORDINAL_POSITION
      `)
    return (r.recordset ?? []).map((row) => ({
      columnName: String(row.ColumnName),
      sqlDataType: String(row.DataType),
      isNullable: row.IsNullable === "YES",
      isIdentity: row.IsIdentity === true || row.IsIdentity === 1,
      isComputed: row.IsComputed === true || row.IsComputed === 1,
    }))
  })
}

export async function listDestinationColumnsFromPool(
  pool: ConnectionPool,
  schema: string,
  tableName: string
): Promise<DestinationColumn[]> {
  assertObject(schema, tableName)
  const r = await pool.request()
    .input("schema", sql.NVarChar(128), schema)
    .input("tableName", sql.NVarChar(128), tableName)
    .query<{
      ColumnName: string
      DataType: string
      IsNullable: string
      IsIdentity: boolean | number
      IsComputed: boolean | number
    }>(`
      SELECT
        c.COLUMN_NAME AS ColumnName,
        c.DATA_TYPE AS DataType,
        c.IS_NULLABLE AS IsNullable,
        COLUMNPROPERTY(OBJECT_ID(QUOTENAME(@schema) + N'.' + QUOTENAME(@tableName)), c.COLUMN_NAME, 'IsIdentity') AS IsIdentity,
        COLUMNPROPERTY(OBJECT_ID(QUOTENAME(@schema) + N'.' + QUOTENAME(@tableName)), c.COLUMN_NAME, 'IsComputed') AS IsComputed
      FROM INFORMATION_SCHEMA.COLUMNS c
      WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @tableName
      ORDER BY c.ORDINAL_POSITION
    `)
  return (r.recordset ?? []).map((row) => ({
    columnName: String(row.ColumnName),
    sqlDataType: String(row.DataType),
    isNullable: row.IsNullable === "YES",
    isIdentity: row.IsIdentity === true || row.IsIdentity === 1,
    isComputed: row.IsComputed === true || row.IsComputed === 1,
  }))
}

export function destinationColumnsForApi(columns: DestinationColumn[]) {
  return columns.map((row) => ({
    columnName: row.columnName,
    sqlDataType: row.sqlDataType,
    fieldDataType: mapSqlTypeToFieldDataType(row.sqlDataType),
    isIdentity: row.isIdentity,
    isComputed: row.isComputed,
    isNullable: row.isNullable,
  }))
}

export type InsertableColumn = { name: string; typeName: string }

export async function loadInsertableColumns(
  pool: ConnectionPool,
  schema: string,
  tableName: string
): Promise<InsertableColumn[]> {
  assertObject(schema, tableName)
  const result = await pool.request()
    .input("schema", sql.NVarChar(128), schema)
    .input("tableName", sql.NVarChar(128), tableName)
    .query<{ name: string; typeName: string }>(`
      SELECT c.name, TYPE_NAME(c.user_type_id) AS typeName
      FROM sys.columns c
      INNER JOIN sys.tables t ON c.object_id = t.object_id
      INNER JOIN sys.schemas s ON t.schema_id = s.schema_id
      WHERE s.name = @schema AND t.name = @tableName
        AND c.is_identity = 0 AND c.is_computed = 0
      ORDER BY c.column_id
    `)
  return (result.recordset ?? []).map((r) => ({
    name: String(r.name),
    typeName: String(r.typeName ?? "nvarchar"),
  }))
}
