import { useCallback, useEffect, useState } from "react"
import { apiDelete, apiGet, apiPost, apiPut } from "../api"
import type { Connection, ConnectionForm } from "../types"
import { defaultConnectionForm } from "../utils"

export function ConnectionsPanel() {
  const [items, setItems] = useState<Connection[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<ConnectionForm>(defaultConnectionForm())
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testMsg, setTestMsg] = useState<string | null>(null)
  const [testOk, setTestOk] = useState(false)
  const [saveNotice, setSaveNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await apiGet<{ items: Connection[] }>("/api/dataflows/connections")
      setItems(data.items ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load connections.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  function edit(c: Connection) {
    setForm({
      id: c.id,
      name: c.name,
      serverName: c.serverName,
      databaseName: c.databaseName,
      username: c.username ?? "",
      password: "",
      authType: c.authType,
      encryptConnection: c.encryptConnection,
      trustServerCertificate: c.trustServerCertificate,
      isActive: c.isActive,
    })
    setTestMsg(null)
    setTestOk(false)
    setSaveNotice(null)
  }

  function resetForm() {
    setForm(defaultConnectionForm())
    setTestMsg(null)
    setTestOk(false)
    setSaveNotice(null)
  }

  async function testConnection() {
    setTesting(true)
    setTestMsg(null)
    setTestOk(false)
    try {
      const data = await apiPost<{ ok: boolean; message?: string; serverVersion?: string; normalizedServer?: string }>(
        "/api/dataflows/connections/test",
        form
      )
      const parts = [data.serverVersion ?? data.message ?? "Connection successful."]
      if (data.normalizedServer) parts.push(`Server: ${data.normalizedServer}`)
      setTestMsg(parts.join(" — "))
      setTestOk(true)
    } catch (e) {
      setTestMsg(e instanceof Error ? e.message : "Connection test failed.")
      setTestOk(false)
    } finally {
      setTesting(false)
    }
  }

  async function saveConnection() {
    if (!form.id && !testOk) {
      setError("Test the connection successfully before saving.")
      return
    }
    const dup = items.find(
      (c) => c.name.toLowerCase() === form.name.trim().toLowerCase() && c.id !== form.id
    )
    if (dup && !window.confirm(`A connection named "${form.name}" already exists. Save another copy anyway?`)) {
      return
    }
    setSaving(true)
    setError(null)
    setSaveNotice(null)
    try {
      if (form.id) {
        await apiPut(`/api/dataflows/connections/${form.id}`, form)
        setSaveNotice(`Connection "${form.name}" updated.`)
      } else {
        await apiPost("/api/dataflows/connections", form)
        setSaveNotice(`Connection "${form.name}" saved.`)
      }
      resetForm()
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save connection.")
    } finally {
      setSaving(false)
    }
  }

  async function remove(id: number) {
    if (!window.confirm("Delete this connection?")) return
    try {
      await apiDelete(`/api/dataflows/connections/${id}`)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete connection.")
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">SQL Connections</h2>
          <button type="button" className="btn btn-secondary text-xs" onClick={resetForm}>
            New connection
          </button>
        </div>
        {loading ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-slate-500">No connections yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((c) => (
              <li key={c.id} className="flex items-start justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{c.name}</p>
                  <p className="text-xs text-slate-500">
                    {c.serverName} / {c.databaseName}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => edit(c)}>
                    Edit
                  </button>
                  <button type="button" className="btn btn-danger px-2 py-1 text-xs" onClick={() => void remove(c.id)}>
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card p-5">
        <h2 className="mb-4 text-lg font-semibold">{form.id ? "Edit connection" : "New connection"}</h2>
        {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {saveNotice && <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{saveNotice}</p>}
        <div className="grid gap-3">
          <input className="input" placeholder="Name" value={form.name} onChange={(e) => { setForm({ ...form, name: e.target.value }); setTestOk(false) }} />
          <div>
            <input
              className="input"
              placeholder="Server (e.g. 20.120.19.20,1433 or host\\instance)"
              value={form.serverName}
              onChange={(e) => { setForm({ ...form, serverName: e.target.value }); setTestOk(false) }}
            />
            <p className="mt-1 text-xs text-slate-500">
              Use comma for port — no spaces. Examples: <code className="text-slate-700">20.120.19.20,1433</code> or{" "}
              <code className="text-slate-700">20.120.19.20\Crownpcc2</code>
            </p>
          </div>
          <input className="input" placeholder="Database" value={form.databaseName} onChange={(e) => { setForm({ ...form, databaseName: e.target.value }); setTestOk(false) }} />
          <select className="select" value={form.authType} onChange={(e) => setForm({ ...form, authType: e.target.value as "sql" | "windows" })}>
            <option value="sql">SQL Authentication</option>
            <option value="windows">Windows Authentication</option>
          </select>
          {form.authType === "sql" && (
            <>
              <input className="input" placeholder="Username" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              <input className="input" type="password" placeholder={form.id ? "Password (leave blank to keep)" : "Password"} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.encryptConnection} onChange={(e) => setForm({ ...form, encryptConnection: e.target.checked })} />
            Encrypt connection
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.trustServerCertificate} onChange={(e) => setForm({ ...form, trustServerCertificate: e.target.checked })} />
            Trust server certificate
          </label>
        </div>
        {testMsg && (
          <p className={`mt-3 rounded-lg px-3 py-2 text-xs ${testOk ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>
            {testMsg}
          </p>
        )}
        {!form.id && !testOk && (
          <p className="mt-2 text-xs text-slate-500">Run Test connection before Save.</p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" disabled={testing} onClick={() => void testConnection()}>
            {testing ? "Testing…" : "Test connection"}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving || !form.name.trim() || (!form.id && !testOk)} onClick={() => void saveConnection()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  )
}
