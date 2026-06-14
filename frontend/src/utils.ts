export function isActive(v: boolean | number | undefined): boolean {
  return v === true || v === 1
}

export function statusBadge(status: string | null | undefined): string {
  const s = (status ?? "").toLowerCase()
  if (s === "completed") return "bg-emerald-100 text-emerald-800"
  if (s === "completedwitherrors") return "bg-amber-100 text-amber-800"
  if (s === "failed") return "bg-red-100 text-red-800"
  if (s === "running") return "bg-blue-100 text-blue-800"
  return "bg-slate-100 text-slate-700"
}

export function formatDate(v: string | null | undefined): string {
  if (!v) return "—"
  const d = new Date(v)
  return Number.isFinite(d.getTime()) ? d.toLocaleString("en-US") : v
}

export function defaultConnectionForm(): import("./types").ConnectionForm {
  return {
    name: "",
    serverName: "",
    databaseName: "",
    username: "",
    password: "",
    authType: "sql",
    encryptConnection: true,
    trustServerCertificate: false,
    isActive: true,
  }
}
