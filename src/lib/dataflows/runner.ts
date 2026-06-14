import sql from "mssql"
import type { ConnectionPool } from "mssql"
import type { ColumnMappingRow, MatchRuleConfig } from "./types.js"
import { withExternalPool, type ConnectionRow } from "./external-sql.js"
import { readAllSourceRows } from "./source-sql.js"
import { loadInsertableColumns } from "./destination-sql.js"
import { executeBulkMerge } from "./bulk-merge.js"
import { formatSqlError } from "./sql-error.js"
import { ensureDestinationStaging } from "./schema.js"

export type DefinitionRow = {
  Id: number
  Name: string
  SourceConnectionId: number
  DestinationConnectionId: number
  SourceSchemaName: string
  SourceTableName: string
  DestinationSchemaName: string
  DestinationTableName: string
  MappingJson: string
  MatchRuleJson: string
  ImportMode: string
  DoNotOverwriteWithBlank: boolean | number
  IsRunning: boolean | number
  CompanyId?: number | null
  DatasetId?: string | null
}

export type RunSummary = {
  runLogId: number
  status: string
  totalRows: number
  insertedRows: number
  updatedRows: number
  skippedRows: number
  errorRows: number
  errorMessage: string | null
  durationSeconds: number
}

async function flushRunProgress(
  pool: ConnectionPool,
  runLogId: number,
  stats: {
    totalRows: number
    insertedRows: number
    updatedRows: number
    skippedRows: number
    errorRows: number
    processedRows?: number
  }
): Promise<void> {
  const processed =
    stats.processedRows ??
    stats.insertedRows + stats.updatedRows + stats.skippedRows + stats.errorRows
  const r = pool.request()
  r.input("runLogId", sql.Int, runLogId)
  r.input("total", sql.Int, stats.totalRows)
  r.input("processed", sql.Int, processed)
  r.input("ins", sql.Int, stats.insertedRows)
  r.input("upd", sql.Int, stats.updatedRows)
  r.input("skip", sql.Int, stats.skippedRows)
  r.input("err", sql.Int, stats.errorRows)
  await r.query(`
    UPDATE dbo.DataflowRunLogs SET
      TotalRows = @total,
      ProcessedRows = @processed,
      InsertedRows = @ins,
      UpdatedRows = @upd,
      SkippedRows = @skip,
      ErrorRows = @err
    WHERE Id = @runLogId AND Status = N'Running'
  `)
}

async function beginDataflowRun(
  metaPool: ConnectionPool,
  definition: DefinitionRow,
  options: {
    triggeredBy: "manual" | "schedule"
    triggeredByUser: string | null
  }
): Promise<number> {
  if (definition.IsRunning === true || definition.IsRunning === 1) {
    throw new Error("Dataflow is already running.")
  }

  await metaPool.request().input("id", sql.Int, definition.Id).query(`
    UPDATE dbo.DataflowDefinitions SET IsRunning = 1, UpdatedAt = SYSUTCDATETIME() WHERE Id = @id
  `)

  const logInsert = await metaPool.request()
    .input("defId", sql.Int, definition.Id)
    .input("triggeredBy", sql.NVarChar(32), options.triggeredBy)
    .input("user", sql.NVarChar(128), options.triggeredByUser)
    .query<{ Id: number }>(`
      INSERT INTO dbo.DataflowRunLogs (DataflowDefinitionId, TriggeredBy, TriggeredByUser, Status)
      OUTPUT INSERTED.Id AS Id
      VALUES (@defId, @triggeredBy, @user, N'Running')
    `)
  const runLogId = Number(logInsert.recordset[0]?.Id)
  if (!Number.isFinite(runLogId)) {
    throw new Error("Failed to create run log.")
  }
  return runLogId
}

export async function runDataflowInBackground(
  metaPool: ConnectionPool,
  definition: DefinitionRow,
  sourceConnection: ConnectionRow,
  destinationConnection: ConnectionRow,
  options: {
    triggeredBy: "manual" | "schedule"
    triggeredByUser: string | null
  }
): Promise<number> {
  const runLogId = await beginDataflowRun(metaPool, definition, options)
  void executeDataflowRun(
    metaPool,
    definition,
    sourceConnection,
    destinationConnection,
    options,
    runLogId
  ).catch((e) => {
    console.error(`Dataflow ${definition.Id} run ${runLogId} failed:`, e)
  })
  return runLogId
}

export async function runDataflow(
  metaPool: ConnectionPool,
  definition: DefinitionRow,
  sourceConnection: ConnectionRow,
  destinationConnection: ConnectionRow,
  options: {
    triggeredBy: "manual" | "schedule"
    triggeredByUser: string | null
  }
): Promise<RunSummary> {
  const runLogId = await beginDataflowRun(metaPool, definition, options)
  return executeDataflowRun(
    metaPool,
    definition,
    sourceConnection,
    destinationConnection,
    options,
    runLogId
  )
}

async function executeDataflowRun(
  metaPool: ConnectionPool,
  definition: DefinitionRow,
  sourceConnection: ConnectionRow,
  destinationConnection: ConnectionRow,
  options: {
    triggeredBy: "manual" | "schedule"
    triggeredByUser: string | null
  },
  runLogId: number
): Promise<RunSummary> {
  const mappings = JSON.parse(definition.MappingJson) as ColumnMappingRow[]
  const matchRule = JSON.parse(definition.MatchRuleJson) as MatchRuleConfig

  const started = Date.now()
  let totalRows = 0
  let insertedRows = 0
  let updatedRows = 0
  let skippedRows = 0
  let errorRows = 0
  let runError: string | null = null

  try {
    await withExternalPool(sourceConnection, undefined, async (sourcePool) => {
      await withExternalPool(destinationConnection, undefined, async (destPool) => {
        await ensureDestinationStaging(destPool)
        const insertable = await loadInsertableColumns(
          destPool,
          definition.DestinationSchemaName,
          definition.DestinationTableName
        )
        const companyId = Number(definition.CompanyId ?? 0)
        const datasetId = definition.DatasetId ? String(definition.DatasetId).trim() : null
        const destHasCompanyId = insertable.some((c) => c.name.toLowerCase() === "companyid")
        const destHasDatasetId = insertable.some((c) => c.name.toLowerCase() === "datasetid")
        if (destHasCompanyId && companyId <= 0) {
          throw new Error("CompanyId is required for this destination table. Edit the dataflow and set Company ID.")
        }
        if (destHasDatasetId && !datasetId) {
          throw new Error("DatasetId is required for this destination table. Edit the dataflow and set Dataset ID.")
        }

        const sourceRows = await readAllSourceRows(
          sourcePool,
          definition.SourceSchemaName,
          definition.SourceTableName
        )
        totalRows = sourceRows.length
        await flushRunProgress(metaPool, runLogId, {
          totalRows,
          insertedRows,
          updatedRows,
          skippedRows,
          errorRows,
        })

        const bulkResult = await executeBulkMerge(metaPool, destPool, {
          runLogId,
          destinationSchema: definition.DestinationSchemaName,
          destinationTable: definition.DestinationTableName,
          sourceRows,
          mappings,
          matchRule,
          importMode: (definition.ImportMode as MatchRuleConfig["importMode"]) || "upsert",
          doNotOverwriteWithBlank: Boolean(definition.DoNotOverwriteWithBlank),
          insertable,
          companyId,
          datasetId,
          onProgress: async (stats) => {
            totalRows = stats.totalRows
            errorRows = stats.errorRows
            await flushRunProgress(metaPool, runLogId, {
              totalRows,
              insertedRows: stats.insertedRows,
              updatedRows: stats.updatedRows,
              skippedRows: stats.skippedRows,
              errorRows: stats.errorRows,
              processedRows:
                stats.rowsProcessed ??
                stats.insertedRows + stats.updatedRows + stats.skippedRows + stats.errorRows,
            })
          },
        })

        totalRows = bulkResult.totalRows
        insertedRows = bulkResult.insertedRows
        updatedRows = bulkResult.updatedRows
        skippedRows = bulkResult.skippedRows
        errorRows = bulkResult.errorRows
        await flushRunProgress(metaPool, runLogId, {
          totalRows,
          insertedRows,
          updatedRows,
          skippedRows,
          errorRows,
        })
      })
    })
  } catch (e) {
    runError = formatSqlError(e)
    console.error(`Dataflow run ${runLogId} error:`, runError, e)
  }

  const durationSec = Math.max(0, Math.round((Date.now() - started) / 1000))
  const status =
    runError ? "Failed"
      : errorRows > 0 && insertedRows + updatedRows === 0 ? "Failed"
        : errorRows > 0 ? "CompletedWithErrors"
          : "Completed"

  await metaPool.request()
    .input("runLogId", sql.Int, runLogId)
    .input("status", sql.NVarChar(32), status)
    .input("duration", sql.Int, durationSec)
    .input("total", sql.Int, totalRows)
    .input("processed", sql.Int, insertedRows + updatedRows + skippedRows + errorRows)
    .input("ins", sql.Int, insertedRows)
    .input("upd", sql.Int, updatedRows)
    .input("skip", sql.Int, skippedRows)
    .input("err", sql.Int, errorRows)
    .input("errMsg", sql.NVarChar(sql.MAX), runError)
    .query(`
      UPDATE dbo.DataflowRunLogs SET
        FinishedAt = SYSUTCDATETIME(),
        DurationSeconds = @duration,
        Status = @status,
        TotalRows = @total,
        ProcessedRows = @processed,
        InsertedRows = @ins,
        UpdatedRows = @upd,
        SkippedRows = @skip,
        ErrorRows = @err,
        ErrorMessage = @errMsg
      WHERE Id = @runLogId
    `)

  await metaPool.request().input("id", sql.Int, definition.Id).query(`
    UPDATE dbo.DataflowDefinitions SET
      IsRunning = 0,
      LastRunAt = SYSUTCDATETIME(),
      UpdatedAt = SYSUTCDATETIME()
    WHERE Id = @id
  `)

  return {
    runLogId,
    status,
    totalRows,
    insertedRows,
    updatedRows,
    skippedRows,
    errorRows,
    errorMessage: runError,
    durationSeconds: durationSec,
  }
}
