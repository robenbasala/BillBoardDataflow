import type { Request, Response } from "express"
import sql from "mssql"
import { z } from "zod"
import { getMetaPool } from "../../db.js"
import { encryptDataflowSecret } from "./crypto.js"
import {
  buildExternalConfig,
  normalizeServerName,
  testExternalConnection,
  type ConnectionRow,
} from "./external-sql.js"
import { autoMapColumns } from "./auto-map.js"
import { computeNextRunAt } from "./scheduler.js"
import { runDataflowInBackground, type DefinitionRow } from "./runner.js"
import {
  listSourceColumns,
  listSourceObjects,
  previewSourceData,
} from "./source-sql.js"
import {
  destinationColumnsForApi,
  listDestinationColumns,
} from "./destination-sql.js"
import type {
  ColumnMappingRow,
  MatchRuleConfig,
  ScheduleConfig,
} from "./types.js"

function connectionDto(row: ConnectionRow): Record<string, unknown> {
  return {
    id: row.Id,
    name: row.Name,
    serverName: row.ServerName,
    databaseName: row.DatabaseName,
    username: row.Username,
    authType: row.AuthType,
    encryptConnection: Boolean(row.EncryptConnection),
    trustServerCertificate: Boolean(row.TrustServerCertificate),
    isActive: Boolean(row.IsActive),
    hasPassword: Boolean(row.EncryptedPassword),
    createdAt: row.CreatedAt ?? null,
    updatedAt: row.UpdatedAt ?? null,
  }
}

async function getConnectionById(
  pool: sql.ConnectionPool,
  id: number
): Promise<ConnectionRow | null> {
  const r = await pool.request().input("id", sql.Int, id).query(`
    SELECT * FROM dbo.DataflowConnections WHERE Id = @id
  `)
  return (r.recordset[0] as ConnectionRow) ?? null
}

const connectionBodySchema = z.object({
  name: z.string().min(1).max(200),
  serverName: z.string().min(1).max(256),
  databaseName: z.string().min(1).max(128),
  username: z.string().max(128).optional().nullable(),
  password: z.string().max(500).optional().nullable(),
  authType: z.enum(["sql", "windows"]).default("sql"),
  encryptConnection: z.boolean().default(true),
  trustServerCertificate: z.boolean().default(false),
  isActive: z.boolean().default(true),
})

export async function getDataflowConnections(_req: Request, res: Response) {
  try {
    const pool = await getMetaPool()
    const r = await pool.request().query(`
      SELECT * FROM dbo.DataflowConnections ORDER BY Name
    `)
    res.json({
      items: (r.recordset as ConnectionRow[]).map(connectionDto),
    })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load connections." })
  }
}

export async function postDataflowConnection(req: Request, res: Response) {
  const parsed = connectionBodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid connection payload." })
    return
  }
  try {
    const pool = await getMetaPool()
    let serverName: string
    try {
      serverName = normalizeServerName(parsed.data.serverName)
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : "Invalid server name." })
      return
    }
    const enc =
      parsed.data.password?.trim() && parsed.data.authType === "sql"
        ? encryptDataflowSecret(parsed.data.password.trim())
        : null
    const r = pool.request()
    r.input("name", sql.NVarChar(200), parsed.data.name)
    r.input("server", sql.NVarChar(256), serverName)
    r.input("db", sql.NVarChar(128), parsed.data.databaseName)
    r.input("user", sql.NVarChar(128), parsed.data.username ?? null)
    r.input("enc", sql.NVarChar(sql.MAX), enc)
    r.input("auth", sql.NVarChar(32), parsed.data.authType)
    r.input("encrypt", sql.Bit, parsed.data.encryptConnection ? 1 : 0)
    r.input("trust", sql.Bit, parsed.data.trustServerCertificate ? 1 : 0)
    r.input("active", sql.Bit, parsed.data.isActive ? 1 : 0)
    const ins = await r.query<{ Id: number }>(`
      INSERT INTO dbo.DataflowConnections (
        Name, ServerName, DatabaseName, Username, EncryptedPassword,
        AuthType, EncryptConnection, TrustServerCertificate, IsActive
      )
      OUTPUT INSERTED.Id AS Id
      VALUES (
        @name, @server, @db, @user, @enc,
        @auth, @encrypt, @trust, @active
      )
    `)
    res.status(201).json({ id: ins.recordset[0]?.Id, ok: true })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to save connection." })
  }
}

export async function putDataflowConnection(req: Request, res: Response) {
  const id = Number(req.params.id)
  const parsed = connectionBodySchema.safeParse(req.body)
  if (!parsed.success || !Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid request." })
    return
  }
  try {
    const pool = await getMetaPool()
    const existing = await getConnectionById(pool, id)
    if (!existing) {
      res.status(404).json({ error: "Connection not found." })
      return
    }
    let enc = existing.EncryptedPassword
    if (parsed.data.password?.trim()) {
      enc = encryptDataflowSecret(parsed.data.password.trim())
    }
    const serverName = normalizeServerName(parsed.data.serverName)
    await pool.request()
      .input("id", sql.Int, id)
      .input("name", sql.NVarChar(200), parsed.data.name)
      .input("server", sql.NVarChar(256), serverName)
      .input("db", sql.NVarChar(128), parsed.data.databaseName)
      .input("user", sql.NVarChar(128), parsed.data.username ?? null)
      .input("enc", sql.NVarChar(sql.MAX), enc)
      .input("auth", sql.NVarChar(32), parsed.data.authType)
      .input("encrypt", sql.Bit, parsed.data.encryptConnection ? 1 : 0)
      .input("trust", sql.Bit, parsed.data.trustServerCertificate ? 1 : 0)
      .input("active", sql.Bit, parsed.data.isActive ? 1 : 0)
      .query(`
        UPDATE dbo.DataflowConnections SET
          Name = @name, ServerName = @server, DatabaseName = @db, Username = @user,
          EncryptedPassword = @enc, AuthType = @auth, EncryptConnection = @encrypt,
          TrustServerCertificate = @trust, IsActive = @active, UpdatedAt = SYSUTCDATETIME()
        WHERE Id = @id
      `)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to update connection." })
  }
}

export async function deleteDataflowConnection(req: Request, res: Response) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    await pool.request().input("id", sql.Int, id).query(`
      DELETE FROM dbo.DataflowConnections WHERE Id = @id
    `)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to delete connection." })
  }
}

export async function postDataflowConnectionTest(req: Request, res: Response) {
  const parsed = connectionBodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid connection payload." })
    return
  }
  try {
    const serverName = normalizeServerName(parsed.data.serverName)
    const row: ConnectionRow = {
      Id: 0,
      Name: parsed.data.name,
      ServerName: serverName,
      DatabaseName: parsed.data.databaseName,
      Username: parsed.data.username ?? null,
      EncryptedPassword: null,
      AuthType: parsed.data.authType,
      EncryptConnection: parsed.data.encryptConnection,
      TrustServerCertificate: parsed.data.trustServerCertificate,
      IsActive: true,
    }
    const config = buildExternalConfig(row, parsed.data.password ?? undefined)
    const result = await testExternalConnection(config)
    res.json({
      ok: true,
      message: "Connection successful.",
      serverVersion: result.serverVersion,
      normalizedServer: serverName,
    })
  } catch (e) {
    let message = e instanceof Error ? e.message : "Connection test failed."
    if (/ENOTFOUND|getaddrinfo/i.test(message)) {
      message += " Check the server format (e.g. 20.120.19.20,1433 or host\\instance)."
    } else if (/login failed/i.test(message)) {
      message += " Verify username, password, and database name (e.g. Tracking, carestream — not AdminDB unless it exists)."
    }
    res.status(400).json({ ok: false, error: message })
  }
}

export async function getDataflowSourceObjects(req: Request, res: Response) {
  const connectionId = Number(req.query.connectionId)
  if (!Number.isFinite(connectionId)) {
    res.status(400).json({ error: "connectionId required." })
    return
  }
  try {
    const pool = await getMetaPool()
    const conn = await getConnectionById(pool, connectionId)
    if (!conn) {
      res.status(404).json({ error: "Connection not found." })
      return
    }
    const objects = await listSourceObjects(conn)
    res.json({ objects })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to list source objects." })
  }
}

export async function getDataflowSourceColumns(req: Request, res: Response) {
  const connectionId = Number(req.query.connectionId)
  const schema = String(req.query.schema ?? "").trim()
  const objectName = String(req.query.objectName ?? "").trim()
  if (!Number.isFinite(connectionId) || !schema || !objectName) {
    res.status(400).json({ error: "connectionId, schema, and objectName required." })
    return
  }
  try {
    const pool = await getMetaPool()
    const conn = await getConnectionById(pool, connectionId)
    if (!conn) {
      res.status(404).json({ error: "Connection not found." })
      return
    }
    const columns = await listSourceColumns(conn, schema, objectName)
    res.json({ columns })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to list columns." })
  }
}

export async function getDataflowPreview(req: Request, res: Response) {
  const connectionId = Number(req.query.connectionId)
  const schema = String(req.query.schema ?? "").trim()
  const objectName = String(req.query.objectName ?? "").trim()
  if (!Number.isFinite(connectionId) || !schema || !objectName) {
    res.status(400).json({ error: "connectionId, schema, and objectName required." })
    return
  }
  try {
    const pool = await getMetaPool()
    const conn = await getConnectionById(pool, connectionId)
    if (!conn) {
      res.status(404).json({ error: "Connection not found." })
      return
    }
    const preview = await previewSourceData(conn, schema, objectName)
    res.json(preview)
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Preview failed." })
  }
}

export async function getDataflowDestinationColumns(req: Request, res: Response) {
  const connectionId = Number(req.query.connectionId)
  const schema = String(req.query.schema ?? "dbo").trim()
  const tableName = String(req.query.tableName ?? "").trim()
  if (!Number.isFinite(connectionId) || !tableName) {
    res.status(400).json({ error: "connectionId and tableName required." })
    return
  }
  try {
    const pool = await getMetaPool()
    const conn = await getConnectionById(pool, connectionId)
    if (!conn) {
      res.status(404).json({ error: "Connection not found." })
      return
    }
    const columns = await listDestinationColumns(conn, schema, tableName)
    res.json({
      schema,
      table: tableName,
      columns: destinationColumnsForApi(columns),
    })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load destination columns." })
  }
}

export async function postDataflowAutoMap(req: Request, res: Response) {
  const body = req.body as {
    sourceColumns?: { name: string; dataType: string }[]
    destinationColumns?: { columnName: string; sqlDataType: string }[]
    existingMappings?: ColumnMappingRow[]
  }
  try {
    const mappings = autoMapColumns(
      body.sourceColumns ?? [],
      (body.destinationColumns ?? []).map((c) => ({
        columnName: c.columnName,
        sqlDataType: c.sqlDataType,
      })),
      body.existingMappings
    )
    res.json({ mappings })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Auto-map failed." })
  }
}

const definitionSchema = z.object({
  name: z.string().min(1).max(200),
  sourceConnectionId: z.number().int().positive(),
  destinationConnectionId: z.number().int().positive(),
  sourceSchemaName: z.string().min(1).max(128),
  sourceTableName: z.string().min(1).max(128),
  sourceObjectType: z.enum(["Table", "View"]).default("Table"),
  destinationSchemaName: z.string().min(1).max(128).default("dbo"),
  destinationTableName: z.string().min(1).max(128),
  companyId: z.number().int().positive().optional().nullable(),
  datasetId: z.string().min(1).max(64).optional().nullable(),
  mappings: z.array(z.record(z.unknown())).default([]),
  matchRule: z.record(z.unknown()),
  schedule: z.object({
    scheduleType: z.enum(["manual", "interval", "daily", "weekly"]),
    intervalHours: z.number().int().positive().nullable().optional(),
    startTime: z.string().nullable().optional(),
    weeklyDays: z.array(z.number()).nullable().optional(),
    isActive: z.boolean().default(true),
  }),
})

export async function getDataflows(_req: Request, res: Response) {
  try {
    const pool = await getMetaPool()
    const r = await pool.request().query(`
      SELECT d.*,
        sc.Name AS SourceConnectionName,
        dc.Name AS DestinationConnectionName,
        (SELECT TOP 1 l.Status FROM dbo.DataflowRunLogs l WHERE l.DataflowDefinitionId = d.Id ORDER BY l.StartedAt DESC) AS LastRunStatus,
        (SELECT TOP 1 l.InsertedRows FROM dbo.DataflowRunLogs l WHERE l.DataflowDefinitionId = d.Id ORDER BY l.StartedAt DESC) AS LastRunInserted,
        (SELECT TOP 1 l.UpdatedRows FROM dbo.DataflowRunLogs l WHERE l.DataflowDefinitionId = d.Id ORDER BY l.StartedAt DESC) AS LastRunUpdated,
        (SELECT TOP 1 l.SkippedRows FROM dbo.DataflowRunLogs l WHERE l.DataflowDefinitionId = d.Id ORDER BY l.StartedAt DESC) AS LastRunSkipped,
        (SELECT TOP 1 l.ErrorRows FROM dbo.DataflowRunLogs l WHERE l.DataflowDefinitionId = d.Id ORDER BY l.StartedAt DESC) AS LastRunErrors
      FROM dbo.DataflowDefinitions d
      INNER JOIN dbo.DataflowConnections sc ON sc.Id = d.SourceConnectionId
      INNER JOIN dbo.DataflowConnections dc ON dc.Id = d.DestinationConnectionId
      ORDER BY d.Name
    `)
    res.json({ items: r.recordset })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load dataflows." })
  }
}

export async function getDataflowById(req: Request, res: Response) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    const r = await pool.request().input("id", sql.Int, id).query(`
      SELECT * FROM dbo.DataflowDefinitions WHERE Id = @id
    `)
    const row = r.recordset[0]
    if (!row) {
      res.status(404).json({ error: "Not found." })
      return
    }
    res.json({
      ...row,
      companyId: row.CompanyId ?? null,
      datasetId: row.DatasetId ?? null,
      mappings: JSON.parse(String(row.MappingJson || "[]")),
      matchRule: JSON.parse(String(row.MatchRuleJson || "{}")),
    })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load dataflow." })
  }
}

async function saveDefinition(
  pool: sql.ConnectionPool,
  body: z.infer<typeof definitionSchema>,
  id?: number
): Promise<number> {
  const schedule = body.schedule as ScheduleConfig
  const nextRunAt = computeNextRunAt(
    schedule.scheduleType,
    schedule.intervalHours ?? null,
    schedule.startTime ?? null
  )
  const matchRule = body.matchRule as MatchRuleConfig
  const companyId = body.companyId ?? null
  const datasetId = body.datasetId?.trim() || null
  const scopeCol = await pool.request().query<{ hasCompanyId: number; hasDatasetId: number }>(`
    SELECT
      COL_LENGTH(N'dbo.DataflowDefinitions', N'CompanyId') AS hasCompanyId,
      COL_LENGTH(N'dbo.DataflowDefinitions', N'DatasetId') AS hasDatasetId
  `)
  const hasCompanyIdCol = Number(scopeCol.recordset[0]?.hasCompanyId) > 0
  const hasDatasetIdCol = Number(scopeCol.recordset[0]?.hasDatasetId) > 0
  const req = pool.request()
  req.input("name", sql.NVarChar(200), body.name)
  req.input("srcConnId", sql.Int, body.sourceConnectionId)
  req.input("destConnId", sql.Int, body.destinationConnectionId)
  req.input("srcSchema", sql.NVarChar(128), body.sourceSchemaName)
  req.input("srcTable", sql.NVarChar(128), body.sourceTableName)
  req.input("objType", sql.NVarChar(16), body.sourceObjectType)
  req.input("destSchema", sql.NVarChar(128), body.destinationSchemaName)
  req.input("destTable", sql.NVarChar(128), body.destinationTableName)
  req.input("map", sql.NVarChar(sql.MAX), JSON.stringify(body.mappings))
  req.input("match", sql.NVarChar(sql.MAX), JSON.stringify(matchRule))
  req.input("importMode", sql.NVarChar(32), matchRule.importMode ?? "upsert")
  req.input("noBlank", sql.Bit, matchRule.doNotOverwriteWithBlank !== false ? 1 : 0)
  req.input("sched", sql.NVarChar(32), schedule.scheduleType)
  req.input("hours", sql.Int, schedule.intervalHours ?? null)
  req.input("start", sql.NVarChar(16), schedule.startTime ?? null)
  req.input("weekly", sql.NVarChar(64), schedule.weeklyDays ? JSON.stringify(schedule.weeklyDays) : null)
  req.input("active", sql.Bit, schedule.isActive ? 1 : 0)
  req.input("next", sql.DateTime2, nextRunAt)
  if (hasCompanyIdCol) req.input("companyId", sql.Int, companyId)
  if (hasDatasetIdCol) req.input("datasetId", sql.NVarChar(64), datasetId)

  if (id != null) {
    req.input("id", sql.Int, id)
    const scopeSet = [
      hasCompanyIdCol ? "CompanyId = @companyId" : null,
      hasDatasetIdCol ? "DatasetId = @datasetId" : null,
    ].filter(Boolean)
    await req.query(`
      UPDATE dbo.DataflowDefinitions SET
        Name = @name,
        SourceConnectionId = @srcConnId,
        DestinationConnectionId = @destConnId,
        SourceSchemaName = @srcSchema,
        SourceTableName = @srcTable,
        SourceObjectType = @objType,
        DestinationSchemaName = @destSchema,
        DestinationTableName = @destTable,
        MappingJson = @map,
        MatchRuleJson = @match,
        ImportMode = @importMode,
        DoNotOverwriteWithBlank = @noBlank,
        ScheduleType = @sched,
        IntervalHours = @hours,
        StartTime = @start,
        WeeklyDaysJson = @weekly,
        IsActive = @active,
        NextRunAt = @next${scopeSet.length ? `,\n        ${scopeSet.join(",\n        ")}` : ""},
        UpdatedAt = SYSUTCDATETIME()
      WHERE Id = @id
    `)
    return id
  }

  const insertCols = [
    "Name", "SourceConnectionId", "DestinationConnectionId",
    "SourceSchemaName", "SourceTableName", "SourceObjectType",
    "DestinationSchemaName", "DestinationTableName",
    "MappingJson", "MatchRuleJson",
    "ImportMode", "DoNotOverwriteWithBlank",
    "ScheduleType", "IntervalHours", "StartTime", "WeeklyDaysJson",
    "IsActive", "NextRunAt",
  ]
  const insertVals = [
    "@name", "@srcConnId", "@destConnId",
    "@srcSchema", "@srcTable", "@objType",
    "@destSchema", "@destTable",
    "@map", "@match",
    "@importMode", "@noBlank",
    "@sched", "@hours", "@start", "@weekly",
    "@active", "@next",
  ]
  if (hasCompanyIdCol) {
    insertCols.push("CompanyId")
    insertVals.push("@companyId")
  }
  if (hasDatasetIdCol) {
    insertCols.push("DatasetId")
    insertVals.push("@datasetId")
  }

  const ins = await req.query<{ Id: number }>(`
    INSERT INTO dbo.DataflowDefinitions (
      ${insertCols.join(", ")}
    )
    OUTPUT INSERTED.Id AS Id
    VALUES (
      ${insertVals.join(", ")}
    )
  `)
  return Number(ins.recordset[0]?.Id)
}

export async function postDataflow(req: Request, res: Response) {
  const parsed = definitionSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid dataflow definition." })
    return
  }
  try {
    const pool = await getMetaPool()
    const id = await saveDefinition(pool, parsed.data)
    res.status(201).json({ id, ok: true })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to save dataflow." })
  }
}

export async function putDataflow(req: Request, res: Response) {
  const id = Number(req.params.id)
  const parsed = definitionSchema.safeParse(req.body)
  if (!parsed.success || !Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid request." })
    return
  }
  try {
    const pool = await getMetaPool()
    await saveDefinition(pool, parsed.data, id)
    res.json({ ok: true, id })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to update dataflow." })
  }
}

export async function deleteDataflow(req: Request, res: Response) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    await pool.request().input("id", sql.Int, id).query(`
      DELETE FROM dbo.DataflowDefinitions WHERE Id = @id
    `)
    res.json({ ok: true })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to delete dataflow." })
  }
}

async function setDataflowActive(req: Request, res: Response, active: boolean) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    await pool.request()
      .input("id", sql.Int, id)
      .input("active", sql.Bit, active ? 1 : 0)
      .query(`
        UPDATE dbo.DataflowDefinitions
        SET IsActive = @active, UpdatedAt = SYSUTCDATETIME()
        WHERE Id = @id
      `)
    res.json({ ok: true, isActive: active })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to update status." })
  }
}

export async function postDataflowEnable(req: Request, res: Response) {
  await setDataflowActive(req, res, true)
}

export async function postDataflowDisable(req: Request, res: Response) {
  await setDataflowActive(req, res, false)
}

export async function postDataflowRun(req: Request, res: Response) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    const defR = await pool.request().input("id", sql.Int, id).query(`
      SELECT * FROM dbo.DataflowDefinitions WHERE Id = @id
    `)
    const def = defR.recordset[0] as DefinitionRow | undefined
    if (!def) {
      res.status(404).json({ error: "Dataflow not found." })
      return
    }
    const sourceConn = await getConnectionById(pool, def.SourceConnectionId)
    const destConn = await getConnectionById(pool, def.DestinationConnectionId)
    if (!sourceConn || !destConn) {
      res.status(400).json({ error: "Source or destination connection not found." })
      return
    }
    const runLogId = await runDataflowInBackground(pool, def, sourceConn, destConn, {
      triggeredBy: "manual",
      triggeredByUser: String(req.headers["x-user-id"] ?? "api"),
    })
    res.status(202).json({
      ok: true,
      runLogId,
      status: "Running",
      totalRows: 0,
      insertedRows: 0,
      updatedRows: 0,
      skippedRows: 0,
      errorRows: 0,
      errorMessage: null,
      durationSeconds: 0,
    })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Run failed." })
  }
}

export async function getDataflowLogs(req: Request, res: Response) {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) {
    res.status(400).json({ error: "Invalid id." })
    return
  }
  try {
    const pool = await getMetaPool()
    const r = await pool.request().input("defId", sql.Int, id).query(`
      SELECT l.*, d.Name AS DataflowName
      FROM dbo.DataflowRunLogs l
      INNER JOIN dbo.DataflowDefinitions d ON d.Id = l.DataflowDefinitionId
      WHERE l.DataflowDefinitionId = @defId
      ORDER BY l.StartedAt DESC
    `)
    res.json({ items: r.recordset })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load logs." })
  }
}

export async function getDataflowRunLog(req: Request, res: Response) {
  const runLogId = Number(req.params.runLogId)
  if (!Number.isFinite(runLogId)) {
    res.status(400).json({ error: "Invalid runLogId." })
    return
  }
  try {
    const pool = await getMetaPool()
    const r = await pool.request().input("id", sql.Int, runLogId).query(`
      SELECT l.*, d.Name AS DataflowName FROM dbo.DataflowRunLogs l
      INNER JOIN dbo.DataflowDefinitions d ON d.Id = l.DataflowDefinitionId
      WHERE l.Id = @id
    `)
    if (!r.recordset[0]) {
      res.status(404).json({ error: "Run log not found." })
      return
    }
    res.json(r.recordset[0])
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load run log." })
  }
}

export async function getDataflowRunLogDetails(req: Request, res: Response) {
  const runLogId = Number(req.params.runLogId)
  const filter = String(req.query.filter ?? "all").toLowerCase()
  if (!Number.isFinite(runLogId)) {
    res.status(400).json({ error: "Invalid runLogId." })
    return
  }
  try {
    const pool = await getMetaPool()
    const req2 = pool.request().input("runLogId", sql.Int, runLogId)
    let where = "RunLogId = @runLogId"
    if (filter === "errors") where += " AND Status = N'Error'"
    else if (filter === "inserted") where += " AND Status = N'Inserted'"
    else if (filter === "updated") where += " AND Status = N'Updated'"
    else if (filter === "skipped") where += " AND Status = N'Skipped'"
    const top =
      filter === "errors" || filter === "updated" || filter === "inserted" ? 5000 : 2000
    const r = await req2.query(`
      SELECT TOP (${top}) * FROM dbo.DataflowRunLogDetails
      WHERE ${where}
      ORDER BY RowNumber
    `)
    res.json({ items: r.recordset })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load log details." })
  }
}

export async function getDataflowRunLogErrorSummary(req: Request, res: Response) {
  const runLogId = Number(req.params.runLogId)
  if (!Number.isFinite(runLogId)) {
    res.status(400).json({ error: "Invalid runLogId." })
    return
  }
  try {
    const pool = await getMetaPool()
    const r = await pool.request().input("runLogId", sql.Int, runLogId).query(`
      SELECT
        ISNULL(NULLIF(LTRIM(RTRIM(ErrorMessage)), N''), N'(no message)') AS ErrorMessage,
        COUNT(*) AS [Count]
      FROM dbo.DataflowRunLogDetails
      WHERE RunLogId = @runLogId AND Status = N'Error'
      GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(ErrorMessage)), N''), N'(no message)')
      ORDER BY COUNT(*) DESC
    `)
    res.json({ items: r.recordset })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load error summary." })
  }
}

export async function getDataflowRunLogSkipSummary(req: Request, res: Response) {
  const runLogId = Number(req.params.runLogId)
  if (!Number.isFinite(runLogId)) {
    res.status(400).json({ error: "Invalid runLogId." })
    return
  }
  try {
    const pool = await getMetaPool()
    const r = await pool.request().input("runLogId", sql.Int, runLogId).query(`
      SELECT
        ISNULL(NULLIF(LTRIM(RTRIM(ErrorMessage)), N''), N'(no message)') AS ErrorMessage,
        COUNT(*) AS [Count]
      FROM dbo.DataflowRunLogDetails
      WHERE RunLogId = @runLogId AND Status = N'Skipped'
      GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(ErrorMessage)), N''), N'(no message)')
      ORDER BY COUNT(*) DESC
    `)
    res.json({ items: r.recordset })
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Failed to load skip summary." })
  }
}
