import sql from "mssql"
import type { ConnectionPool } from "mssql"
import { getMetaPool } from "../../db.js"
import { runDataflow, type DefinitionRow } from "./runner.js"
import type { ConnectionRow } from "./external-sql.js"

const TICK_MS = Number(process.env.DATAFLOW_SCHEDULER_MS ?? 60_000)
let schedulerStarted = false

function computeNextRunAt(
  scheduleType: string,
  intervalHours: number | null,
  startTime: string | null
): Date | null {
  const now = new Date()
  if (scheduleType === "manual") return null
  if (scheduleType === "interval") {
    const h = Number(intervalHours)
    if (!Number.isFinite(h) || h <= 0) return null
    return new Date(now.getTime() + h * 3600_000)
  }
  if (scheduleType === "daily" && startTime) {
    const [hh, mm] = startTime.split(":").map((x) => Number(x))
    const next = new Date(now)
    next.setUTCHours(hh || 0, mm || 0, 0, 0)
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1)
    return next
  }
  return new Date(now.getTime() + 24 * 3600_000)
}

async function loadConnection(pool: ConnectionPool, id: number): Promise<ConnectionRow | null> {
  const r = await pool.request().input("id", sql.Int, id).query<ConnectionRow>(`
    SELECT * FROM dbo.DataflowConnections
    WHERE Id = @id AND IsActive = 1
  `)
  return r.recordset[0] ?? null
}

async function tickScheduledDataflows(): Promise<void> {
  const pool = await getMetaPool()
  const due = await pool.request().query<
    DefinitionRow & { ScheduleType: string; IntervalHours: number | null; StartTime: string | null }
  >(`
    SELECT TOP 5 *
    FROM dbo.DataflowDefinitions
    WHERE IsActive = 1
      AND IsRunning = 0
      AND ScheduleType <> N'manual'
      AND (NextRunAt IS NULL OR NextRunAt <= SYSUTCDATETIME())
    ORDER BY NextRunAt ASC
  `)

  for (const def of due.recordset ?? []) {
    const sourceConn = await loadConnection(pool, def.SourceConnectionId)
    const destConn = await loadConnection(pool, def.DestinationConnectionId)
    if (!sourceConn || !destConn) continue
    try {
      await runDataflow(pool, def, sourceConn, destConn, {
        triggeredBy: "schedule",
        triggeredByUser: null,
      })
    } catch (err) {
      console.error(`Scheduled dataflow ${def.Id} failed:`, err)
    }
    const next = computeNextRunAt(def.ScheduleType, def.IntervalHours, def.StartTime)
    await pool.request().input("id", sql.Int, def.Id).input("next", sql.DateTime2, next).query(`
      UPDATE dbo.DataflowDefinitions SET NextRunAt = @next WHERE Id = @id
    `)
  }
}

export function bootstrapDataflowScheduler(): void {
  if (schedulerStarted) return
  schedulerStarted = true

  void (async () => {
    try {
      const pool = await getMetaPool()
      const { recoverStaleDataflowRuns } = await import("./recover-stale-runs.js")
      await recoverStaleDataflowRuns(pool)
    } catch (e) {
      console.error("Dataflow stale-run recovery:", e)
    }
  })()

  if (!Number.isFinite(TICK_MS) || TICK_MS < 30_000) return
  setInterval(() => {
    void tickScheduledDataflows().catch((e) => {
      console.error("Dataflow scheduler tick:", e)
    })
  }, TICK_MS)
  void tickScheduledDataflows().catch((e) => {
    console.error("Dataflow scheduler initial tick:", e)
  })
}

export { computeNextRunAt }
