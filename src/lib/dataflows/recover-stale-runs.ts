import type { ConnectionPool } from "mssql"

export async function recoverStaleDataflowRuns(pool: ConnectionPool): Promise<number> {
  const running = await pool.request().query<{ Cnt: number }>(`
    SELECT COUNT(*) AS Cnt FROM dbo.DataflowRunLogs WHERE Status = N'Running'
  `)
  const stuckDefs = await pool.request().query<{ Cnt: number }>(`
    SELECT COUNT(*) AS Cnt FROM dbo.DataflowDefinitions WHERE IsRunning = 1
  `)
  const runCnt = Number(running.recordset[0]?.Cnt ?? 0)
  const defCnt = Number(stuckDefs.recordset[0]?.Cnt ?? 0)
  if (runCnt === 0 && defCnt === 0) return 0

  await pool.request().query(`
    UPDATE dbo.DataflowRunLogs SET
      Status = N'Failed',
      FinishedAt = SYSUTCDATETIME(),
      ErrorMessage = N'Run interrupted (server restarted or process stopped).'
    WHERE Status = N'Running'
  `)

  await pool.request().query(`
    UPDATE dbo.DataflowDefinitions SET IsRunning = 0, UpdatedAt = SYSUTCDATETIME()
    WHERE IsRunning = 1
  `)

  const recovered = Math.max(runCnt, defCnt)
  if (recovered > 0) {
    console.log(`Dataflows: recovered ${recovered} stale run(s).`)
  }
  return recovered
}
