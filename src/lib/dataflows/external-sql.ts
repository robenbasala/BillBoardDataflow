import sql from "mssql"
import type { ConnectionPool } from "mssql"
import { decryptDataflowSecret } from "./crypto.js"
import { applyParsedServerToConfig, parseServerName } from "./parse-server-name.js"
import type { DataflowAuthType } from "./types.js"

export type ConnectionRow = {
  Id: number
  Name: string
  ServerName: string
  DatabaseName: string
  Username: string | null
  EncryptedPassword: string | null
  AuthType: string
  EncryptConnection: boolean | number
  TrustServerCertificate: boolean | number
  IsActive: boolean | number
  CreatedAt?: Date | string
  UpdatedAt?: Date | string | null
  CreatedBy?: string | null
}

export function normalizeServerName(raw: string): string {
  return parseServerName(raw).canonical
}

export function buildExternalConfig(row: ConnectionRow, passwordPlain?: string): sql.config {
  const authType = (row.AuthType || "sql").toLowerCase() as DataflowAuthType
  const encrypt = row.EncryptConnection === true || row.EncryptConnection === 1
  const trust = row.TrustServerCertificate === true || row.TrustServerCertificate === 1
  const parsed = parseServerName(row.ServerName)

  const baseOptions = {
    encrypt,
    trustServerCertificate: trust,
  }

  if (authType === "windows") {
    const config: sql.config = {
      server: parsed.host,
      database: row.DatabaseName.trim(),
      options: {
        ...baseOptions,
        trustedConnection: true,
      },
      requestTimeout: 120_000,
      connectionTimeout: 30_000,
    }
    applyParsedServerToConfig(config, parsed)
    return config
  }

  const user = row.Username?.trim() || ""
  let password = passwordPlain ?? ""
  if (!password && row.EncryptedPassword) {
    password = decryptDataflowSecret(row.EncryptedPassword)
  }
  if (!user || !password) {
    throw new Error("SQL authentication requires username and password.")
  }

  const config: sql.config = {
    server: parsed.host,
    database: row.DatabaseName.trim(),
    user,
    password,
    options: baseOptions,
    requestTimeout: 120_000,
    connectionTimeout: 30_000,
  }
  applyParsedServerToConfig(config, parsed)
  return config
}

async function connectExternalPool(config: sql.config): Promise<ConnectionPool> {
  const pool = new sql.ConnectionPool(config)
  await pool.connect()
  return pool
}

export async function testExternalConnection(
  config: sql.config
): Promise<{ ok: true; serverVersion: string }> {
  const pool = await connectExternalPool(config)
  try {
    const r = await pool.request().query<{ v: string }>(`SELECT @@VERSION AS v`)
    const serverVersion = String(r.recordset[0]?.v ?? "Connected").slice(0, 200)
    return { ok: true, serverVersion }
  } finally {
    try {
      await pool.close()
    } catch {
      /* ignore */
    }
  }
}

export async function withExternalPool<T>(
  row: ConnectionRow,
  passwordPlain: string | undefined,
  fn: (pool: ConnectionPool) => Promise<T>,
  options?: { requestTimeoutMs?: number }
): Promise<T> {
  const config = buildExternalConfig(row, passwordPlain)
  if (options?.requestTimeoutMs != null) {
    config.requestTimeout = options.requestTimeoutMs
  }
  const pool = await connectExternalPool(config)
  try {
    return await fn(pool)
  } finally {
    try {
      await pool.close()
    } catch {
      /* ignore */
    }
  }
}
