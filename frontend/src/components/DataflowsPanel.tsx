import { useCallback, useEffect, useState } from "react"
import { apiDelete, apiGet, apiPost } from "../api"
import type { Connection, DataflowItem } from "../types"
import { formatDate, isActive, statusBadge } from "../utils"
import { DataflowWizard } from "./DataflowWizard"
import { RunLogsModal } from "./RunLogsModal"

export function DataflowsPanel() {
  const [items, setItems] = useState<DataflowItem[]>([])
  const [connections, setConnections] = useState<Connection[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [editId, setEditId] = useState<number | null>(null)
  const [runningId, setRunningId] = useState<number | null>(null)
  const [logsFor, setLogsFor] = useState<{ id: number; name: string } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [flows, conns] = await Promise.all([
        apiGet<{ items: DataflowItem[] }>("/api/dataflows"),
        apiGet<{ items: Connection[] }>("/api/dataflows/connections"),
      ])
      setItems(flows.items ?? [])
      setConnections(conns.items ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load dataflows.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function runNow(df: DataflowItem) {
    if (!window.confirm(`Run dataflow "${df.Name}" now?`)) return
    setRunningId(df.Id)
    try {
      await apiPost(`/api/dataflows/${df.Id}/run`, {})
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Run failed.")
    } finally {
      setRunningId(null)
    }
  }

  async function toggleActive(df: DataflowItem) {
    try {
      const path = isActive(df.IsActive) ? "disable" : "enable"
      await apiPost(`/api/dataflows/${df.Id}/${path}`, {})
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update status.")
    }
  }

  async function remove(id: number) {
    if (!window.confirm("Delete this dataflow?")) return
    try {
      await apiDelete(`/api/dataflows/${id}`)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete dataflow.")
    }
  }

  function openCreate() {
    setEditId(null)
    setWizardOpen(true)
  }

  function openEdit(id: number) {
    setEditId(id)
    setWizardOpen(true)
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">SQL → SQL Dataflows</h2>
          <p className="text-sm text-slate-500">Transfer data between two SQL Server databases</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-secondary" onClick={() => void load()}>
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={openCreate} disabled={connections.length === 0}>
            + New dataflow
          </button>
        </div>
      </div>

      {connections.length === 0 && !loading && (
        <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Create at least one SQL connection on the Connections tab first.
        </p>
      )}

      {error && <p className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : items.length === 0 ? (
        <div className="card p-8 text-center text-slate-500">
          <p>No dataflows defined yet.</p>
          <button type="button" className="btn btn-primary mt-4" onClick={openCreate} disabled={connections.length === 0}>
            Create your first dataflow
          </button>
        </div>
      ) : (
        <div className="grid gap-4">
          {items.map((df) => (
            <div key={df.Id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold">{df.Name}</h3>
                    <span className={`rounded px-2 py-0.5 text-xs ${isActive(df.IsActive) ? "bg-emerald-100 text-emerald-800" : "bg-slate-200"}`}>
                      {isActive(df.IsActive) ? "Active" : "Inactive"}
                    </span>
                    {(df.IsRunning === true || df.IsRunning === 1) && (
                      <span className="rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-800">Running…</span>
                    )}
                    {df.LastRunStatus && (
                      <span className={`rounded px-2 py-0.5 text-xs ${statusBadge(df.LastRunStatus)}`}>
                        {df.LastRunStatus}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-slate-600">
                    {df.SourceConnectionName}: {df.SourceSchemaName}.{df.SourceTableName}
                    <span className="mx-2 text-slate-400">→</span>
                    {df.DestinationConnectionName}: {df.DestinationSchemaName}.{df.DestinationTableName}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Last run: {formatDate(df.LastRunAt)} — +{df.LastRunInserted ?? 0} / ~{df.LastRunUpdated ?? 0} / skip{" "}
                    {df.LastRunSkipped ?? 0} / err {df.LastRunErrors ?? 0}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-primary px-3 py-1 text-xs" disabled={runningId === df.Id} onClick={() => void runNow(df)}>
                    {runningId === df.Id ? "…" : "Run"}
                  </button>
                  <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => setLogsFor({ id: df.Id, name: df.Name })}>
                    Logs
                  </button>
                  <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => openEdit(df.Id)}>
                    Edit
                  </button>
                  <button type="button" className="btn btn-secondary px-3 py-1 text-xs" onClick={() => void toggleActive(df)}>
                    {isActive(df.IsActive) ? "Disable" : "Enable"}
                  </button>
                  <button type="button" className="btn btn-danger px-3 py-1 text-xs" onClick={() => void remove(df.Id)}>
                    Delete
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {wizardOpen && (
        <DataflowWizard
          connections={connections}
          editId={editId}
          onClose={() => setWizardOpen(false)}
          onSaved={() => void load()}
        />
      )}

      {logsFor && (
        <RunLogsModal
          dataflowId={logsFor.id}
          dataflowName={logsFor.name}
          onClose={() => setLogsFor(null)}
        />
      )}
    </div>
  )
}
