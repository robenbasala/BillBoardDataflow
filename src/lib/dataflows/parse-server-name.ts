import sql from "mssql"

export type ParsedServer = {
  /** Canonical string stored in DB, e.g. 20.120.19.20,1433 or host\\instance */
  canonical: string
  host: string
  port?: number
  instanceName?: string
}
/** Normalize common SQL Server server strings (spaces, port, named instance). */
export function parseServerName(raw: string): ParsedServer {
  let s = raw.trim()
  if (!s) {
    throw new Error("Server name is required.")
  }

  s = s.replace(/\s+,/g, ",").replace(/,\s+/g, ",").replace(/\s+/g, "")

  let host = s
  let port: number | undefined
  let instanceName: string | undefined

  // host,port\instance  e.g. 20.120.19.20,1433\Crownpcc2
  const hostPortInstance = s.match(/^([^,\\]+),(\d+)\\([^\\]+)$/i)
  if (hostPortInstance) {
    host = hostPortInstance[1]!
    port = Number(hostPortInstance[2])
    instanceName = hostPortInstance[3]
  } else {
    // host\instance,port  e.g. 20.120.19.20\Crownpcc2,1433
    const hostInstancePort = s.match(/^([^\\]+)\\([^,]+),(\d+)$/i)
    if (hostInstancePort) {
      host = hostInstancePort[1]!
      instanceName = hostInstancePort[2]
      port = Number(hostInstancePort[3])
    } else {
      // host,port
      const hostPort = s.match(/^([^,]+),(\d+)$/i)
      if (hostPort) {
        host = hostPort[1]!
        port = Number(hostPort[2])
      } else {
        // host\instance
        const hostInstance = s.match(/^([^\\]+)\\([^\\]+)$/i)
        if (hostInstance) {
          host = hostInstance[1]!
          instanceName = hostInstance[2]
        } else if (s.includes(":")) {
          // host:port
          const [h, p] = s.split(":", 2)
          host = h!
          const n = Number(p)
          if (Number.isFinite(n) && n > 0) port = n
        }
      }
    }
  }

  if (port != null && (!Number.isFinite(port) || port <= 0 || port > 65535)) {
    throw new Error("Invalid TCP port in server name.")
  }

  let canonical = host
  if (port != null && instanceName) {
    canonical = `${host},${port}\\${instanceName}`
  } else if (port != null) {
    canonical = `${host},${port}`
  } else if (instanceName) {
    canonical = `${host}\\${instanceName}`
  }

  return { canonical, host, port, instanceName }
}

export function applyParsedServerToConfig(
  config: { server: string; port?: number; options?: sql.IOptions },
  parsed: ParsedServer
): void {
  config.server = parsed.host
  if (parsed.port != null) {
    config.port = parsed.port
  }
  if (parsed.instanceName && parsed.port == null) {
    config.options = {
      ...config.options,
      instanceName: parsed.instanceName,
    }
    config.server = `${parsed.host}\\${parsed.instanceName}`
  }
}
