import "dotenv/config"
import cors from "cors"
import express from "express"
import { getMetaPool, closeMetaPool } from "./db.js"
import { ensureDataflowSchema } from "./lib/dataflows/schema.js"
import { bootstrapDataflowScheduler } from "./lib/dataflows/scheduler.js"
import * as df from "./lib/dataflows/handlers.js"

const app = express()
const port = Number(process.env.PORT ?? 4100)

app.use(cors())
app.use(express.json({ limit: "2mb" }))

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "billboard-dataflow", sqlToSql: true })
})

app.get("/api/dataflows/connections", df.getDataflowConnections)
app.post("/api/dataflows/connections", df.postDataflowConnection)
app.post("/api/dataflows/connections/test", df.postDataflowConnectionTest)
app.put("/api/dataflows/connections/:id", df.putDataflowConnection)
app.delete("/api/dataflows/connections/:id", df.deleteDataflowConnection)

app.get("/api/dataflows/source-objects", df.getDataflowSourceObjects)
app.get("/api/dataflows/source-columns", df.getDataflowSourceColumns)
app.get("/api/dataflows/preview", df.getDataflowPreview)
app.get("/api/dataflows/destination-columns", df.getDataflowDestinationColumns)
app.post("/api/dataflows/auto-map", df.postDataflowAutoMap)

app.get("/api/dataflows", df.getDataflows)
app.post("/api/dataflows", df.postDataflow)
app.get("/api/dataflows/logs/:runLogId/details", df.getDataflowRunLogDetails)
app.get("/api/dataflows/logs/:runLogId/error-summary", df.getDataflowRunLogErrorSummary)
app.get("/api/dataflows/logs/:runLogId/skip-summary", df.getDataflowRunLogSkipSummary)
app.get("/api/dataflows/logs/:runLogId", df.getDataflowRunLog)
app.get("/api/dataflows/:id/logs", df.getDataflowLogs)
app.get("/api/dataflows/:id", df.getDataflowById)
app.put("/api/dataflows/:id", df.putDataflow)
app.delete("/api/dataflows/:id", df.deleteDataflow)
app.post("/api/dataflows/:id/enable", df.postDataflowEnable)
app.post("/api/dataflows/:id/disable", df.postDataflowDisable)
app.post("/api/dataflows/:id/run", df.postDataflowRun)

async function main() {
  const pool = await getMetaPool()
  await ensureDataflowSchema(pool)
  bootstrapDataflowScheduler()

  app.listen(port, () => {
    console.log(`Billboard Dataflow (SQL → SQL) listening on http://localhost:${port}`)
  })
}

main().catch((e) => {
  console.error("Failed to start:", e)
  process.exit(1)
})

process.on("SIGINT", () => {
  void closeMetaPool().finally(() => process.exit(0))
})

process.on("SIGTERM", () => {
  void closeMetaPool().finally(() => process.exit(0))
})
