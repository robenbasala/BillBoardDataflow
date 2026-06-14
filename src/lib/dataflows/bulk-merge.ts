import sql from "mssql"
import type { ConnectionPool } from "mssql"
import { applyTransform, isBlankValue } from "./transforms.js"
import type { ColumnMappingRow, MatchRuleConfig } from "./types.js"
import { bracketQuoteIdent, qualifiedTable } from "./sql-identifiers.js"
import type { InsertableColumn } from "./destination-sql.js"

const STAGING_TABLE = "dbo.DataflowMergeStaging"
const MAP_PROGRESS_EVERY = 500
const MERGE_TIMEOUT_MS = 600_000
const PROTECTED = new Set([
  "trackingitemid",
  "companyid",
  "datasetid",
  "createdat",
])

function hasColumn(insertable: InsertableColumn[], name: string): boolean {
  return insertable.some((c) => c.name.toLowerCase() === name.toLowerCase())
}

function colName(insertable: InsertableColumn[], name: string): string | undefined {
  return insertable.find((c) => c.name.toLowerCase() === name.toLowerCase())?.name
}

function datasetScopeClause(tgtAlias: string, datasetId: string | null, insertable: InsertableColumn[]): string {
  if (!datasetId?.trim() || !hasColumn(insertable, "datasetid")) return ""
  const col = colName(insertable, "datasetid")!
  return ` AND ${tgtAlias}.${bracketQuoteIdent(col)} = @datasetId`
}

export type BulkMergeResult = {
  totalRows: number
  insertedRows: number
  updatedRows: number
  skippedRows: number
  errorRows: number
  rowsProcessed?: number
}

type StagingRow = {
  rowNumber: number
  matchKeyValue: string
  values: Record<string, unknown>
  sourceRow: Record<string, unknown>
}

type RowError = {
  rowNumber: number
  matchKeyValue: string | null
  message: string
  sourceRow: Record<string, unknown>
}

function readSourceCell(row: Record<string, unknown>, col: string): unknown {
  if (col in row) return row[col]
  const lower = col.toLowerCase()
  for (const k of Object.keys(row)) {
    if (k.toLowerCase() === lower) return row[k]
  }
  return undefined
}

function buildMappedRow(
  sourceRow: Record<string, unknown>,
  mappings: ColumnMappingRow[],
  doNotOverwriteBlank: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const m of mappings) {
    if (m.ignore || !m.destinationColumn) continue
    const raw = readSourceCell(sourceRow, m.sourceColumn)
    let rule = m.transformRule
    if (doNotOverwriteBlank && isBlankValue(raw)) {
      rule = "skip_blank_overwrite"
    }
    const val = applyTransform(raw, rule, m.defaultValue)
    if (val === undefined) continue
    out[m.destinationColumn] = val
  }
  return out
}

function matchKeyValue(
  mapped: Record<string, unknown>,
  keys: string[]
): { ok: boolean; value: string } {
  const bits: string[] = []
  for (const k of keys) {
    const v = mapped[k] ?? mapped[k.toLowerCase()]
    if (isBlankValue(v)) return { ok: false, value: "" }
    bits.push(`${k}=${String(v)}`)
  }
  return { ok: true, value: bits.join("|") }
}

function resolveMappedCol(mapped: Record<string, unknown>, key: string): unknown {
  if (key in mapped) return mapped[key]
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(mapped)) {
    if (k.toLowerCase() === lower) return v
  }
  return undefined
}

function sqlCastExpr(srcAlias: string, colName: string, typeName: string): string {
  const src = `${srcAlias}.${bracketQuoteIdent(colName)}`
  const t = typeName.toLowerCase()
  if (t === "bit") {
    return `CASE WHEN ${src} IS NULL OR LTRIM(RTRIM(CAST(${src} AS NVARCHAR(MAX)))) = N'' THEN NULL WHEN LOWER(LTRIM(RTRIM(CAST(${src} AS NVARCHAR(32))))) IN (N'1',N'true',N'yes',N'y') THEN CAST(1 AS BIT) ELSE CAST(0 AS BIT) END`
  }
  if (["int", "smallint", "tinyint", "bigint"].includes(t)) return `TRY_CAST(${src} AS BIGINT)`
  if (["decimal", "numeric", "money", "smallmoney", "float", "real"].includes(t)) {
    return `TRY_CAST(${src} AS FLOAT)`
  }
  if (t === "date") return `TRY_CAST(${src} AS DATE)`
  if (["datetime", "datetime2", "smalldatetime"].includes(t)) return `TRY_CAST(${src} AS DATETIME2)`
  return `${src}`
}

function blankGuard(
  tgtAlias: string,
  srcAlias: string,
  colName: string,
  typeName: string,
  doNotOverwriteBlank: boolean
): string {
  const tgt = `${tgtAlias}.${bracketQuoteIdent(colName)}`
  const casted = sqlCastExpr(srcAlias, colName, typeName)
  if (!doNotOverwriteBlank) return casted
  const src = `${srcAlias}.${bracketQuoteIdent(colName)}`
  return `CASE WHEN ${src} IS NULL OR LTRIM(RTRIM(CAST(${src} AS NVARCHAR(MAX)))) = N'' THEN ${tgt} ELSE ${casted} END`
}

async function insertLogDetailsBatch(
  metaPool: ConnectionPool,
  runLogId: number,
  rows: RowError[],
  status: string
): Promise<void> {
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100)
    const req = metaPool.request()
    req.input("runLogId", sql.Int, runLogId)
    const values: string[] = []
    chunk.forEach((r, idx) => {
      const p = `d${idx}`
      req.input(`${p}rn`, sql.Int, r.rowNumber)
      req.input(`${p}st`, sql.NVarChar(32), status)
      req.input(`${p}mk`, sql.NVarChar(500), r.matchKeyValue)
      req.input(`${p}em`, sql.NVarChar(sql.MAX), r.message)
      req.input(`${p}sj`, sql.NVarChar(sql.MAX), JSON.stringify(r.sourceRow).slice(0, 4000))
      values.push(`(@runLogId, @${p}rn, @${p}st, NULL, @${p}mk, @${p}em, @${p}sj)`)
    })
    if (values.length === 0) continue
    await req.query(`
      INSERT INTO dbo.DataflowRunLogDetails (
        RunLogId, RowNumber, Status, ActionType, MatchKeyValue, ErrorMessage, SourceRowJson
      ) VALUES ${values.join(", ")}
    `)
  }
}

function jsonPath(col: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(col)) return `'$.${col}'`
  return `'$."${col.replace(/"/g, '\\"')}"'`
}

function buildOpenJsonWith(destCols: string[]): string {
  return destCols
    .map((c) => `${bracketQuoteIdent(c)} NVARCHAR(MAX) ${jsonPath(c)}`)
    .join(",\n        ")
}

function buildStagingFlatSrc(destCols: string[]): string {
  const colSelect = destCols.map((c) => `j.${bracketQuoteIdent(c)}`).join(", ")
  return `
    SELECT s.RowNumber, s.MatchKeyValue, ${colSelect}
    FROM ${STAGING_TABLE} s
    CROSS APPLY OPENJSON(s.MappedJson) WITH (
        ${buildOpenJsonWith(destCols)}
    ) j
    WHERE s.RunLogId = @runLogId
  `
}

async function clearStaging(destPool: ConnectionPool, runLogId: number): Promise<void> {
  await destPool.request().input("runLogId", sql.Int, runLogId).query(`
    DELETE FROM ${STAGING_TABLE} WHERE RunLogId = @runLogId
  `)
}

async function insertStagingBatches(
  transaction: sql.Transaction,
  runLogId: number,
  rows: StagingRow[]
): Promise<void> {
  const insertBatch = 200
  for (let i = 0; i < rows.length; i += insertBatch) {
    const batch = rows.slice(i, i + insertBatch)
    const req = new sql.Request(transaction)
    req.input("runLogId", sql.Int, runLogId)
    const values: string[] = []
    batch.forEach((row, idx) => {
      req.input(`rn${idx}`, sql.Int, row.rowNumber)
      req.input(`mk${idx}`, sql.NVarChar(500), row.matchKeyValue)
      req.input(`sj${idx}`, sql.NVarChar(sql.MAX), JSON.stringify(row.sourceRow).slice(0, 4000))
      req.input(`mj${idx}`, sql.NVarChar(sql.MAX), JSON.stringify(row.values))
      values.push(`(@runLogId, @rn${idx}, @mk${idx}, @sj${idx}, @mj${idx})`)
    })
    await req.query(`
      INSERT INTO ${STAGING_TABLE} (RunLogId, RowNumber, MatchKeyValue, SourceRowJson, MappedJson)
      VALUES ${values.join(", ")}
    `)
  }
}

function resolveKeyColNames(keys: string[], destCols: string[]): string[] {
  return keys.map((k) => destCols.find((c) => c.toLowerCase() === k.toLowerCase()) ?? k)
}

function buildOnClause(keyCols: string[]): string {
  return keyCols
    .map((k) => `tgt.${bracketQuoteIdent(k)} = ${sqlCastExpr("src", k, "nvarchar")}`)
    .join(" AND ")
}

async function findSourceDuplicateRows(
  request: sql.Request,
  stagingFlatSrc: string,
  keyCols: string[]
): Promise<{ rowNumber: number; matchKeyValue: string }[]> {
  const partitionCols = keyCols.map((k) => `s.${bracketQuoteIdent(k)}`).join(", ")
  const r = await request.query<{ RowNumber: number; MatchKeyValue: string }>(`
    SELECT x.RowNumber, x.MatchKeyValue
    FROM (
      SELECT s.RowNumber, s.MatchKeyValue,
        ROW_NUMBER() OVER (PARTITION BY ${partitionCols} ORDER BY s.RowNumber) AS _rn
      FROM (${stagingFlatSrc}) s
    ) x
    WHERE x._rn > 1
  `)
  return (r.recordset ?? []).map((x) => ({
    rowNumber: Number(x.RowNumber),
    matchKeyValue: String(x.MatchKeyValue ?? ""),
  }))
}

async function findSkippedByMode(
  request: sql.Request,
  stagingFlatSrc: string,
  destQualified: string,
  keyCols: string[],
  mode: "insert" | "update",
  datasetId: string | null,
  insertable: InsertableColumn[]
): Promise<{ rowNumber: number; matchKeyValue: string }[]> {
  const joinOn = keyCols
    .map((k) => `s.${bracketQuoteIdent(k)} = tgt.${bracketQuoteIdent(k)}`)
    .join(" AND ")
  const ds = datasetScopeClause("tgt", datasetId, insertable)
  const existsClause =
    mode === "insert"
      ? `EXISTS (SELECT 1 FROM ${destQualified} tgt WHERE ${joinOn}${ds})`
      : `NOT EXISTS (SELECT 1 FROM ${destQualified} tgt WHERE ${joinOn}${ds})`
  const r = await request.query<{ RowNumber: number; MatchKeyValue: string }>(`
    SELECT s.RowNumber, s.MatchKeyValue
    FROM (${stagingFlatSrc}) s
    WHERE ${existsClause}
  `)
  return (r.recordset ?? []).map((x) => ({
    rowNumber: Number(x.RowNumber),
    matchKeyValue: String(x.MatchKeyValue ?? ""),
  }))
}

async function logSkippedRows(
  metaPool: ConnectionPool,
  runLogId: number,
  rows: RowError[]
): Promise<void> {
  if (rows.length === 0) return
  await insertLogDetailsBatch(metaPool, runLogId, rows, "Skipped")
}

async function logMergeOutputs(
  metaPool: ConnectionPool,
  runLogId: number,
  outputs: Array<{ MergeAction: string; RowNumber: number; MatchKeyValue: string | null }>,
  stagingByRow: Map<number, StagingRow>
): Promise<void> {
  const inserted: RowError[] = []
  const updated: RowError[] = []
  for (const row of outputs) {
    const action = String(row.MergeAction ?? "").toUpperCase()
    const rowNum = Number(row.RowNumber)
    const staging = stagingByRow.get(rowNum)
    const entry: RowError = {
      rowNumber: rowNum,
      matchKeyValue: row.MatchKeyValue ?? staging?.matchKeyValue ?? null,
      message: action === "INSERT" ? "Inserted into destination." : "Updated in destination.",
      sourceRow: staging?.sourceRow ?? {},
    }
    if (action === "INSERT") inserted.push(entry)
    else if (action === "UPDATE") updated.push(entry)
  }
  if (inserted.length > 0) await insertLogDetailsBatch(metaPool, runLogId, inserted, "Inserted")
  if (updated.length > 0) await insertLogDetailsBatch(metaPool, runLogId, updated, "Updated")
}

async function findDuplicateDestinationKeys(
  request: sql.Request,
  keyCols: string[],
  stagingFlatSrc: string,
  destQualified: string,
  datasetId: string | null,
  insertable: InsertableColumn[]
): Promise<{ rowNumber: number; matchKeyValue: string }[]> {
  const dsWhere = datasetScopeClause("tgt", datasetId, insertable).replace(/^ AND /, " WHERE ")
  const tgtGroupCols = keyCols.map((k) => `tgt.${bracketQuoteIdent(k)}`).join(", ")
  const sJoinCols = keyCols
    .map((k) => `s.${bracketQuoteIdent(k)} = d.${bracketQuoteIdent(k)}`)
    .join(" AND ")
  const r = await request.query<{ RowNumber: number; MatchKeyValue: string }>(`
    ;WITH DupKeys AS (
      SELECT ${tgtGroupCols}
      FROM ${destQualified} tgt
      ${dsWhere || ""}
      GROUP BY ${tgtGroupCols}
      HAVING COUNT(*) > 1
    )
    SELECT s.RowNumber, s.MatchKeyValue
    FROM (${stagingFlatSrc}) s
    INNER JOIN DupKeys d ON ${sJoinCols}
  `)
  return (r.recordset ?? []).map((x) => ({
    rowNumber: Number(x.RowNumber),
    matchKeyValue: String(x.MatchKeyValue ?? ""),
  }))
}

function buildMergeSql(options: {
  mode: MatchRuleConfig["importMode"]
  keyCols: string[]
  destCols: string[]
  insertable: InsertableColumn[]
  doNotOverwriteBlank: boolean
  updateOnlyMapped: boolean
  insertWhenNoMatch: boolean
  stagingFlatSrc: string
  destQualified: string
  companyId: number
  datasetId: string | null
}): string {
  const {
    mode,
    keyCols,
    destCols,
    insertable,
    doNotOverwriteBlank,
    updateOnlyMapped,
    insertWhenNoMatch,
    stagingFlatSrc,
    destQualified,
    companyId,
    datasetId,
  } = options
  const byName = new Map(insertable.map((c) => [c.name.toLowerCase(), c]))
  const onClause = buildOnClause(keyCols)
  const datasetClause = datasetScopeClause("tgt", datasetId, insertable)

  const updateCols = destCols.filter((c) => {
    const lc = c.toLowerCase()
    if (PROTECTED.has(lc) || lc === "updatedat") return false
    if (keyCols.some((k) => k.toLowerCase() === lc)) return false
    return updateOnlyMapped ? true : byName.has(lc)
  })

  const setClauses = updateCols.map((c) => {
    const col = byName.get(c.toLowerCase())
    const typeName = col?.typeName ?? "nvarchar"
    return `tgt.${bracketQuoteIdent(c)} = ${blankGuard("tgt", "src", c, typeName, doNotOverwriteBlank)}`
  })
  if (byName.has("updatedat")) {
    setClauses.push(`tgt.${bracketQuoteIdent(byName.get("updatedat")!.name)} = SYSUTCDATETIME()`)
  }

  const insertCols: string[] = []
  const insertVals: string[] = []
  if (hasColumn(insertable, "companyid") && companyId > 0) {
    insertCols.push(bracketQuoteIdent(colName(insertable, "companyid")!))
    insertVals.push("@companyId")
  }
  if (hasColumn(insertable, "datasetid") && datasetId?.trim()) {
    insertCols.push(bracketQuoteIdent(colName(insertable, "datasetid")!))
    insertVals.push("@datasetId")
  }
  for (const c of destCols) {
    const lc = c.toLowerCase()
    if (PROTECTED.has(lc)) continue
    if (!byName.has(lc)) continue
    insertCols.push(bracketQuoteIdent(c))
    const col = byName.get(lc)
    insertVals.push(sqlCastExpr("src", c, col?.typeName ?? "nvarchar"))
  }
  if (byName.has("isactive") && !destCols.some((c) => c.toLowerCase() === "isactive")) {
    insertCols.push(bracketQuoteIdent(byName.get("isactive")!.name))
    insertVals.push("CAST(1 AS BIT)")
  }
  if (byName.has("ishotcase") && !destCols.some((c) => c.toLowerCase() === "ishotcase")) {
    insertCols.push(bracketQuoteIdent(byName.get("ishotcase")!.name))
    insertVals.push("CAST(0 AS BIT)")
  }
  if (byName.has("createdat") && !destCols.some((c) => c.toLowerCase() === "createdat")) {
    insertCols.push(bracketQuoteIdent(byName.get("createdat")!.name))
    insertVals.push("SYSUTCDATETIME()")
  }
  if (byName.has("updatedat") && !destCols.some((c) => c.toLowerCase() === "updatedat")) {
    insertCols.push(bracketQuoteIdent(byName.get("updatedat")!.name))
    insertVals.push("SYSUTCDATETIME()")
  }

  const partitionCols = keyCols.map((k) => `src.${bracketQuoteIdent(k)}`).join(", ")
  const dedupedSrc = `
    SELECT d.RowNumber, d.MatchKeyValue, ${destCols.map((c) => `d.${bracketQuoteIdent(c)}`).join(", ")}
    FROM (
      SELECT src.*,
        ROW_NUMBER() OVER (PARTITION BY ${partitionCols} ORDER BY src.RowNumber) AS _rn
      FROM (${stagingFlatSrc}) src
    ) d
    WHERE d._rn = 1
  `

  const fallbackCol = bracketQuoteIdent(destCols[0] ?? "Id")
  const updateSet =
    setClauses.length > 0
      ? setClauses.join(",\n        ")
      : `tgt.${fallbackCol} = tgt.${fallbackCol}`
  const insertClause = insertWhenNoMatch
    ? `WHEN NOT MATCHED BY TARGET THEN INSERT (${insertCols.join(", ")})\n        VALUES (${insertVals.join(", ")})`
    : ""

  let whenClauses = ""
  if (mode === "update") {
    whenClauses = `
      WHEN MATCHED THEN UPDATE SET
        ${updateSet}
    `
  } else if (mode === "insert") {
    whenClauses = `
      WHEN NOT MATCHED BY TARGET THEN INSERT (${insertCols.join(", ")})
        VALUES (${insertVals.join(", ")})
    `
  } else {
    whenClauses = `
      WHEN MATCHED THEN UPDATE SET
        ${updateSet}
      ${insertClause}
    `
  }

  return `
    DECLARE @mergeOut TABLE (
      MergeAction NVARCHAR(10) NOT NULL,
      RowNumber INT NOT NULL,
      MatchKeyValue NVARCHAR(500) NULL
    );

    MERGE ${destQualified} AS tgt
    USING (${dedupedSrc}) AS src
    ON (${onClause})${datasetClause}
    ${whenClauses}
    OUTPUT $action, src.RowNumber, src.MatchKeyValue
      INTO @mergeOut (MergeAction, RowNumber, MatchKeyValue);

    SELECT MergeAction, RowNumber, MatchKeyValue FROM @mergeOut;
  `
}

export async function executeBulkMerge(
  metaPool: ConnectionPool,
  destPool: ConnectionPool,
  options: {
    runLogId: number
    destinationSchema: string
    destinationTable: string
    sourceRows: Record<string, unknown>[]
    mappings: ColumnMappingRow[]
    matchRule: MatchRuleConfig
    importMode: MatchRuleConfig["importMode"]
    doNotOverwriteWithBlank: boolean
    insertable: InsertableColumn[]
    companyId: number
    datasetId: string | null
    onProgress?: (stats: BulkMergeResult) => Promise<void>
  }
): Promise<BulkMergeResult> {
  const {
    runLogId,
    destinationSchema,
    destinationTable,
    sourceRows,
    mappings,
    matchRule,
    importMode,
    doNotOverwriteWithBlank,
    insertable,
    companyId,
    datasetId,
    onProgress,
  } = options

  const destQualified = qualifiedTable(destinationSchema, destinationTable)
  const activeMappings = mappings.filter((m) => !m.ignore && m.destinationColumn)
  const destCols = [...new Set(activeMappings.map((m) => m.destinationColumn!).filter(Boolean))]
  const keys = matchRule.matchKeys?.length ? matchRule.matchKeys : destCols.slice(0, 1)
  const keyCols = resolveKeyColNames(keys, destCols)
  const mode = matchRule.importMode || importMode

  const stagingRows: StagingRow[] = []
  const errors: RowError[] = []
  const mappingSkips: RowError[] = []
  let skippedRows = 0

  for (let idx = 0; idx < sourceRows.length; idx++) {
    const sourceRow = sourceRows[idx]!
    const rowNum = idx + 1
    try {
      const mapped = buildMappedRow(sourceRow, activeMappings, doNotOverwriteWithBlank)
      for (const m of activeMappings) {
        if (!m.required) continue
        const dest = m.destinationColumn!
        const v = mapped[dest]
        if (isBlankValue(v) && isBlankValue(m.defaultValue)) {
          throw new Error(`Required field ${dest} is missing.`)
        }
      }
      const mk = matchKeyValue(mapped, keys)
      if (!mk.ok) {
        if (matchRule.logMissingMatchKeyAsError) {
          errors.push({
            rowNumber: rowNum,
            matchKeyValue: null,
            message: "Missing match key value.",
            sourceRow,
          })
          continue
        }
        if (matchRule.skipWhenMatchKeyMissing) {
          skippedRows++
          mappingSkips.push({
            rowNumber: rowNum,
            matchKeyValue: null,
            message: "Missing match key value (skipped per rule).",
            sourceRow,
          })
          continue
        }
      }
      const values: Record<string, unknown> = {}
      for (const col of destCols) {
        const v = resolveMappedCol(mapped, col)
        if (v !== undefined) values[col] = v
      }
      for (const k of keys) {
        const destKey = destCols.find((c) => c.toLowerCase() === k.toLowerCase()) ?? k
        if (!(destKey in values)) {
          const v = resolveMappedCol(mapped, k)
          if (v !== undefined) values[destKey] = v
        }
      }
      stagingRows.push({
        rowNumber: rowNum,
        matchKeyValue: mk.value,
        values,
        sourceRow,
      })
    } catch (e) {
      errors.push({
        rowNumber: rowNum,
        matchKeyValue: null,
        message: e instanceof Error ? e.message : "Row mapping failed.",
        sourceRow,
      })
    }

    if (onProgress && rowNum % MAP_PROGRESS_EVERY === 0) {
      await onProgress({
        totalRows: sourceRows.length,
        insertedRows: 0,
        updatedRows: 0,
        skippedRows,
        errorRows: errors.length,
        rowsProcessed: skippedRows + stagingRows.length + errors.length,
      })
    }
  }

  if (errors.length > 0) {
    await insertLogDetailsBatch(metaPool, runLogId, errors, "Error")
  }
  if (mappingSkips.length > 0) {
    await logSkippedRows(metaPool, runLogId, mappingSkips)
  }

  if (onProgress) {
    await onProgress({
      totalRows: sourceRows.length,
      insertedRows: 0,
      updatedRows: 0,
      skippedRows,
      errorRows: errors.length,
      rowsProcessed: skippedRows + stagingRows.length + errors.length,
    })
  }

  const totalRows = sourceRows.length
  let insertedRows = 0
  let updatedRows = 0
  let errorRows = errors.length

  if (stagingRows.length === 0) {
    return { totalRows, insertedRows, updatedRows, skippedRows, errorRows }
  }

  await clearStaging(destPool, runLogId)
  const stagingFlatSrc = buildStagingFlatSrc(destCols)

  const transaction = new sql.Transaction(destPool)
  await transaction.begin()
  const request = new sql.Request(transaction)
  ;(request as sql.Request & { timeout: number }).timeout = MERGE_TIMEOUT_MS
  request.input("runLogId", sql.Int, runLogId)
  if (companyId > 0) request.input("companyId", sql.Int, companyId)
  if (datasetId?.trim()) request.input("datasetId", sql.NVarChar(64), datasetId.trim())

  try {
    await insertStagingBatches(transaction, runLogId, stagingRows)

    const sourceDupes = await findSourceDuplicateRows(request, stagingFlatSrc, keyCols)
    if (sourceDupes.length > 0) {
      skippedRows += sourceDupes.length
      await logSkippedRows(
        metaPool,
        runLogId,
        sourceDupes.map((d) => ({
          rowNumber: d.rowNumber,
          matchKeyValue: d.matchKeyValue,
          message: "Duplicate match key in source (deduplicated).",
          sourceRow: stagingRows.find((s) => s.rowNumber === d.rowNumber)?.sourceRow ?? {},
        }))
      )
    }

    const dupes = await findDuplicateDestinationKeys(
      request,
      keyCols,
      stagingFlatSrc,
      destQualified,
      datasetId,
      insertable
    )
    if (dupes.length > 0) {
      errorRows += dupes.length
      await insertLogDetailsBatch(
        metaPool,
        runLogId,
        dupes.map((d) => ({
          rowNumber: d.rowNumber,
          matchKeyValue: d.matchKeyValue,
          message: "Duplicate match key in destination.",
          sourceRow: stagingRows.find((s) => s.rowNumber === d.rowNumber)?.sourceRow ?? {},
        })),
        "Error"
      )
      const dupeSet = new Set(dupes.map((d) => d.rowNumber))
      await request.query(`
        DELETE FROM ${STAGING_TABLE}
        WHERE RunLogId = @runLogId AND RowNumber IN (${[...dupeSet].join(", ") || "0"})
      `)
    }

    const mergeSql = buildMergeSql({
      mode,
      keyCols,
      destCols,
      insertable,
      doNotOverwriteBlank: doNotOverwriteWithBlank,
      updateOnlyMapped: matchRule.updateOnlyMappedFields !== false,
      insertWhenNoMatch: matchRule.insertWhenNoMatch !== false,
      stagingFlatSrc,
      destQualified,
      companyId,
      datasetId,
    })

    const mergeResult = await request.query<{
      MergeAction: string
      RowNumber: number
      MatchKeyValue: string | null
    }>(mergeSql)

    const outputs = mergeResult.recordset ?? []
    const mergedRowNumbers = new Set(outputs.map((row) => Number(row.RowNumber)))
    for (const row of outputs) {
      const action = String(row.MergeAction ?? "").toUpperCase()
      if (action === "INSERT") insertedRows++
      else if (action === "UPDATE") updatedRows++
    }

    const removedRows = new Set([
      ...dupes.map((d) => d.rowNumber),
      ...sourceDupes.map((d) => d.rowNumber),
    ])
    const noMergeAction = stagingRows.filter(
      (s) => !mergedRowNumbers.has(s.rowNumber) && !removedRows.has(s.rowNumber)
    )

    if (mode === "insert") {
      const modeSkips = await findSkippedByMode(
        request,
        stagingFlatSrc,
        destQualified,
        keyCols,
        "insert",
        datasetId,
        insertable
      )
      if (modeSkips.length > 0) {
        skippedRows += modeSkips.length
        await logSkippedRows(
          metaPool,
          runLogId,
          modeSkips.map((d) => ({
            rowNumber: d.rowNumber,
            matchKeyValue: d.matchKeyValue,
            message: "Row already exists in destination (insert mode).",
            sourceRow: stagingRows.find((s) => s.rowNumber === d.rowNumber)?.sourceRow ?? {},
          }))
        )
      }
    } else if (mode === "update") {
      const modeSkips = await findSkippedByMode(
        request,
        stagingFlatSrc,
        destQualified,
        keyCols,
        "update",
        datasetId,
        insertable
      )
      if (modeSkips.length > 0) {
        skippedRows += modeSkips.length
        await logSkippedRows(
          metaPool,
          runLogId,
          modeSkips.map((d) => ({
            rowNumber: d.rowNumber,
            matchKeyValue: d.matchKeyValue,
            message: "No matching row in destination (update mode).",
            sourceRow: stagingRows.find((s) => s.rowNumber === d.rowNumber)?.sourceRow ?? {},
          }))
        )
      }
    } else if (!matchRule.insertWhenNoMatch) {
      const modeSkips = await findSkippedByMode(
        request,
        stagingFlatSrc,
        destQualified,
        keyCols,
        "update",
        datasetId,
        insertable
      )
      if (modeSkips.length > 0) {
        skippedRows += modeSkips.length
        await logSkippedRows(
          metaPool,
          runLogId,
          modeSkips.map((d) => ({
            rowNumber: d.rowNumber,
            matchKeyValue: d.matchKeyValue,
            message: "No matching row in destination (upsert, insert disabled).",
            sourceRow: stagingRows.find((s) => s.rowNumber === d.rowNumber)?.sourceRow ?? {},
          }))
        )
      }
    } else if (noMergeAction.length > 0) {
      skippedRows += noMergeAction.length
      await logSkippedRows(
        metaPool,
        runLogId,
        noMergeAction.map((s) => ({
          rowNumber: s.rowNumber,
          matchKeyValue: s.matchKeyValue,
          message: "Merge produced no action for this row.",
          sourceRow: s.sourceRow,
        }))
      )
    }

    const stagingByRow = new Map(stagingRows.map((s) => [s.rowNumber, s]))
    await transaction.commit()
    await logMergeOutputs(metaPool, runLogId, outputs, stagingByRow)
  } catch (e) {
    try {
      await transaction.rollback()
    } catch {
      /* ignore */
    }
    throw e
  } finally {
    await clearStaging(destPool, runLogId).catch(() => undefined)
  }

  const result: BulkMergeResult = {
    totalRows,
    insertedRows,
    updatedRows,
    skippedRows,
    errorRows,
  }

  if (onProgress) await onProgress(result)
  return result
}
