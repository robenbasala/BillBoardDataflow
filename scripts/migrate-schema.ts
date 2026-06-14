import "dotenv/config"
import { getMetaPool, closeMetaPool } from "../src/db.js"
import { ensureDataflowSchema } from "../src/lib/dataflows/schema.js"

const pool = await getMetaPool()
await ensureDataflowSchema(pool)
const r = await pool.request().query(`
  SELECT
    COL_LENGTH('dbo.DataflowDefinitions', 'DestinationConnectionId') AS HasDestConn,
    COL_LENGTH('dbo.DataflowDefinitions', 'DestinationSchemaName') AS HasDestSchema
`)
console.log("Migration OK:", r.recordset[0])
await closeMetaPool()
