import sql from "mssql"
import type { ConnectionPool } from "mssql"

let metaPool: ConnectionPool | null = null

export async function getMetaPool(): Promise<ConnectionPool> {
  if (metaPool?.connected) return metaPool

  const cs = process.env.META_DB_CONNECTION_STRING?.trim()
  if (!cs) {
    throw new Error("META_DB_CONNECTION_STRING is not configured.")
  }

  metaPool = await sql.connect(cs)
  return metaPool
}

export async function closeMetaPool(): Promise<void> {
  if (metaPool) {
    try {
      await metaPool.close()
    } catch {
      /* ignore */
    }
    metaPool = null
  }
}
