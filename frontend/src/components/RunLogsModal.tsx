import { useCallback, useEffect, useState } from "react"
import { apiGet } from "../api"
import type { RunLog, RunLogDetail } from "../types"
import { formatDate, statusBadge } from "../utils"

type Props = {
  dataflowId: number
  dataflowName: string
  onClose: () => void
}

export function RunLogsModal({ dataflowId, dataflowName, onClose }: Props) {
  const [logs, setLogs] = useState<RunLog[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [details, setDetails] = useState<RunLogDetail[]>([])
  const [filter, setFilter] = useState("all")
  const [loading, setLoading] = useState(true)
  const [detailsLoading, setDetailsLoading] = useState(false)

  const loadLogs = useCallback(async () => {
    setLoading(true)
    try {
      const data = await apiGet<{ items: RunLog[] }>(`/api/dataflows/${dataflowId}/logs`)
      setLogs(data.items ?? [])
      if (data.items?.[0]) setSelectedId(data.items[0].Id)
    } finally {
      setLoading(false)
    }
  }, [dataflowId])

  useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  useEffect(() => {
    if (!selectedId) return
    setDetailsLoading(true)
    void apiGet<{ items: RunLogDetail[] }>(`/api/dataflows/logs/${selectedId}/details?filter=${filter}`)
      .then((data) => setDetails(data.items ?? []))
      .finally(() => setDetailsLoading(false))
  }, [selectedId, filter])

  const selected = logs.find((l) => l.Id === selectedId)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="card flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-lg font-semibold">Run logs — {dataflowName}</h2>
            <p className="text-xs text-slate-500">Dataflow #{dataflowId}</p>
          </div>
          <button type="button" className="btn btn-secondary px-3 py-1" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 md:grid-cols-[280px_1fr]">
          <div className="overflow-y-auto border-b border-slate-200 p-3 md:border-b-0 md:border-r">
            {loading ? (
              <p className="text-sm text-slate-500">Loading…</p>
            ) : logs.length === 0 ? (
              <p className="text-sm text-slate-500">No run logs yet.</p>
            ) : (
              logs.map((log) => (
                <button
                  key={log.Id}
                  type="button"
                  onClick={() => setSelectedId(log.Id)}
                  className={`mb-2 w-full rounded-lg border px-3 py-2 text-left text-sm ${
                    selectedId === log.Id ? "border-blue-400 bg-blue-50" : "border-slate-200 bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`rounded px-2 py-0.5 text-xs ${statusBadge(log.Status)}`}>{log.Status}</span>
                    <span className="text-xs text-slate-500">#{log.Id}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{formatDate(log.StartedAt)}</p>
                  <p className="text-xs text-slate-500">
                    +{log.InsertedRows} / ~{log.UpdatedRows} / skip {log.SkippedRows} / err {log.ErrorRows}
                  </p>
                </button>
              ))
            )}
          </div>

          <div className="flex min-h-0 flex-col p-4">
            {selected && (
              <div className="mb-3 rounded-lg bg-slate-50 p-3 text-sm">
                <p>
                  <strong>Status:</strong> {selected.Status}
                </p>
                <p>
                  <strong>Rows:</strong> {selected.TotalRows} — Insert {selected.InsertedRows}, Update{" "}
                  {selected.UpdatedRows}, Skip {selected.SkippedRows}, Error {selected.ErrorRows}
                </p>
                {selected.ErrorMessage && <p className="text-red-700">{selected.ErrorMessage}</p>}
              </div>
            )}
            <div className="mb-2 flex gap-2">
              {(["all", "errors", "inserted", "updated", "skipped"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`rounded px-2 py-1 text-xs ${filter === f ? "bg-blue-600 text-white" : "bg-slate-200"}`}
                  onClick={() => setFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
              {detailsLoading ? (
                <p className="p-4 text-sm text-slate-500">Loading details…</p>
              ) : details.length === 0 ? (
                <p className="p-4 text-sm text-slate-500">No rows found.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-100">
                    <tr>
                      <th className="px-2 py-2 text-left">#</th>
                      <th className="px-2 py-2 text-left">Status</th>
                      <th className="px-2 py-2 text-left">Match key</th>
                      <th className="px-2 py-2 text-left">Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {details.map((d) => (
                      <tr key={d.Id} className="border-t border-slate-100">
                        <td className="px-2 py-1">{d.RowNumber}</td>
                        <td className="px-2 py-1">{d.Status}</td>
                        <td className="px-2 py-1">{d.MatchKeyValue ?? "—"}</td>
                        <td className="px-2 py-1">{d.ErrorMessage ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
