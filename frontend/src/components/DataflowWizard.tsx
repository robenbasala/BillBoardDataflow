import { useEffect, useMemo, useState } from "react"
import { apiGet, apiPost, apiPut } from "../api"
import type { ColumnMapping, Connection, DestColumn, SourceObject } from "../types"

const STEPS = [
  "Source connection",
  "Source table",
  "Destination table",
  "Column mapping",
  "Upsert rules",
  "Review & save",
] as const

type Props = {
  connections: Connection[]
  editId: number | null
  onClose: () => void
  onSaved: () => void
}

export function DataflowWizard({ connections, editId, onClose, onSaved }: Props) {
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [sourceConnId, setSourceConnId] = useState<number | "">("")
  const [destConnId, setDestConnId] = useState<number | "">("")
  const [sourceObjects, setSourceObjects] = useState<SourceObject[]>([])
  const [sourceSearch, setSourceSearch] = useState("")
  const [selectedSource, setSelectedSource] = useState<SourceObject | null>(null)
  const [destSchema, setDestSchema] = useState("dbo")
  const [destTable, setDestTable] = useState("")
  const [destObjects, setDestObjects] = useState<SourceObject[]>([])
  const [destSearch, setDestSearch] = useState("")

  const [preview, setPreview] = useState<{ columns: string[]; rows: Record<string, unknown>[] } | null>(null)
  const [sourceColumns, setSourceColumns] = useState<{ columnName: string; dataType: string }[]>([])
  const [destColumns, setDestColumns] = useState<DestColumn[]>([])
  const [mappings, setMappings] = useState<ColumnMapping[]>([])

  const [name, setName] = useState("")
  const [companyId, setCompanyId] = useState<number | "">("")
  const [datasetId, setDatasetId] = useState("")
  const [importMode, setImportMode] = useState<"insert" | "update" | "upsert">("upsert")
  const [matchKeys, setMatchKeys] = useState("")
  const [doNotOverwriteWithBlank, setDoNotOverwriteWithBlank] = useState(true)
  const [scheduleType, setScheduleType] = useState<"manual" | "interval">("manual")
  const [intervalHours, setIntervalHours] = useState(24)

  useEffect(() => {
    if (!editId) return
    void (async () => {
      setBusy(true)
      try {
        const row = await apiGet<Record<string, unknown>>(`/api/dataflows/${editId}`)
        setName(String(row.Name ?? ""))
        setSourceConnId(Number(row.SourceConnectionId))
        setDestConnId(Number(row.DestinationConnectionId))
        setSelectedSource({
          schemaName: String(row.SourceSchemaName),
          objectName: String(row.SourceTableName),
          objectType: String(row.SourceObjectType ?? "Table"),
        })
        setDestSchema(String(row.DestinationSchemaName ?? "dbo"))
        setDestTable(String(row.DestinationTableName ?? ""))
        setCompanyId(row.CompanyId != null ? Number(row.CompanyId) : row.companyId != null ? Number(row.companyId) : "")
        setDatasetId(String(row.DatasetId ?? row.datasetId ?? ""))
        setMappings((row.mappings as ColumnMapping[]) ?? [])
        const mr = row.matchRule as { importMode?: string; matchKeys?: string[]; doNotOverwriteWithBlank?: boolean }
        setImportMode((mr.importMode as typeof importMode) ?? "upsert")
        setMatchKeys((mr.matchKeys ?? []).join(", "))
        setDoNotOverwriteWithBlank(mr.doNotOverwriteWithBlank !== false)
        setScheduleType(String(row.ScheduleType) === "interval" ? "interval" : "manual")
        setIntervalHours(Number(row.IntervalHours ?? 24))
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load dataflow.")
      } finally {
        setBusy(false)
      }
    })()
  }, [editId])

  const filteredSource = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase()
    if (!q) return sourceObjects
    return sourceObjects.filter(
      (o) =>
        o.schemaName.toLowerCase().includes(q) ||
        o.objectName.toLowerCase().includes(q)
    )
  }, [sourceObjects, sourceSearch])

  const filteredDest = useMemo(() => {
    const q = destSearch.trim().toLowerCase()
    if (!q) return destObjects
    return destObjects.filter(
      (o) =>
        o.schemaName.toLowerCase().includes(q) ||
        o.objectName.toLowerCase().includes(q)
    )
  }, [destObjects, destSearch])

  async function loadSourceObjects() {
    if (!sourceConnId) return
    setBusy(true)
    setError(null)
    try {
      const data = await apiGet<{ objects: SourceObject[] }>(
        `/api/dataflows/source-objects?connectionId=${sourceConnId}`
      )
      setSourceObjects(data.objects ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.")
    } finally {
      setBusy(false)
    }
  }

  async function loadDestObjects() {
    if (!destConnId) return
    setBusy(true)
    try {
      const data = await apiGet<{ objects: SourceObject[] }>(
        `/api/dataflows/source-objects?connectionId=${destConnId}`
      )
      setDestObjects(data.objects ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.")
    } finally {
      setBusy(false)
    }
  }

  async function loadPreviewAndColumns() {
    if (!sourceConnId || !selectedSource) return
    setBusy(true)
    setError(null)
    try {
      const q = new URLSearchParams({
        connectionId: String(sourceConnId),
        schema: selectedSource.schemaName,
        objectName: selectedSource.objectName,
      })
      const [previewData, colsData] = await Promise.all([
        apiGet<{ columns: string[]; rows: Record<string, unknown>[]; warning?: string }>(
          `/api/dataflows/preview?${q}`
        ),
        apiGet<{ columns: { columnName: string; dataType: string }[] }>(
          `/api/dataflows/source-columns?${q}`
        ),
      ])
      setPreview({ columns: previewData.columns, rows: previewData.rows })
      setSourceColumns(
        (colsData.columns ?? []).map((c) => ({
          columnName: c.columnName,
          dataType: c.dataType,
        }))
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.")
    } finally {
      setBusy(false)
    }
  }

  async function loadDestColumnsAndMap() {
    if (!destConnId || !destTable.trim()) return
    setBusy(true)
    setError(null)
    try {
      const q = new URLSearchParams({
        connectionId: String(destConnId),
        schema: destSchema,
        tableName: destTable,
      })
      const data = await apiGet<{ columns: DestColumn[] }>(
        `/api/dataflows/destination-columns?${q}`
      )
      const cols = data.columns ?? []
      setDestColumns(cols)
      const mapRes = await apiPost<{ mappings: ColumnMapping[] }>("/api/dataflows/auto-map", {
        sourceColumns: sourceColumns.map((c) => ({ name: c.columnName, dataType: c.dataType })),
        destinationColumns: cols.map((c) => ({
          columnName: c.columnName,
          sqlDataType: c.sqlDataType,
        })),
        existingMappings: mappings,
      })
      setMappings(mapRes.mappings ?? [])
      if (!matchKeys.trim() && cols[0]) {
        const keyCol =
          cols.find((c) => /^uniqueid$/i.test(c.columnName)) ??
          cols.find((c) => /unique/i.test(c.columnName)) ??
          cols.find((c) => /id$/i.test(c.columnName) && !/companyid|datasetid|trackingitemid/i.test(c.columnName)) ??
          cols[0]
        setMatchKeys(keyCol.columnName)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.")
    } finally {
      setBusy(false)
    }
  }

  async function save(runAfter: boolean) {
    if (!sourceConnId || !destConnId || !selectedSource || !destTable.trim()) return
    if (!companyId || Number(companyId) <= 0) {
      setError("Company ID is required.")
      return
    }
    if (!datasetId.trim()) {
      setError("Dataset ID is required.")
      return
    }
    if (!matchKeys.trim()) {
      setError("Destination match key field is required.")
      return
    }
    setBusy(true)
    setError(null)
    try {
      const body = {
        name: name.trim() || "Dataflow",
        sourceConnectionId: sourceConnId,
        destinationConnectionId: destConnId,
        sourceSchemaName: selectedSource.schemaName,
        sourceTableName: selectedSource.objectName,
        sourceObjectType: selectedSource.objectType === "View" ? "View" : "Table",
        destinationSchemaName: destSchema,
        destinationTableName: destTable,
        companyId: Number(companyId),
        datasetId: datasetId.trim(),
        mappings,
        matchRule: {
          importMode,
          matchKeys: matchKeys.split(",").map((s) => s.trim()).filter(Boolean),
          doNotOverwriteWithBlank,
          updateOnlyMappedFields: true,
          insertWhenNoMatch: true,
          skipWhenMatchKeyMissing: true,
          logMissingMatchKeyAsError: true,
        },
        schedule: {
          scheduleType,
          intervalHours: scheduleType === "interval" ? intervalHours : null,
          startTime: null,
          weeklyDays: null,
          isActive: true,
        },
      }
      const data = editId
        ? await apiPut<{ id?: number }>(`/api/dataflows/${editId}`, body)
        : await apiPost<{ id?: number }>("/api/dataflows", body)
      const id = editId ?? data.id
      if (runAfter && id) {
        await apiPost(`/api/dataflows/${id}/run`, {})
      }
      onSaved()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save dataflow.")
    } finally {
      setBusy(false)
    }
  }

  async function nextStep() {
    if (step === 0 && sourceConnId) await loadSourceObjects()
    if (step === 1 && selectedSource) await loadPreviewAndColumns()
    if (step === 2 && destConnId) {
      if (destObjects.length === 0) await loadDestObjects()
      if (destTable.trim()) await loadDestColumnsAndMap()
    }
    if (step === 3) await loadDestColumnsAndMap()
    setStep((s) => Math.min(s + 1, STEPS.length - 1))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="card flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">{editId ? "Edit dataflow" : "New dataflow — SQL → SQL"}</h2>
            <button type="button" className="btn btn-secondary px-3 py-1" onClick={onClose}>
              Cancel
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {STEPS.map((label, i) => (
              <span
                key={label}
                className={`rounded-full px-3 py-1 text-xs ${
                  i === step ? "bg-blue-600 text-white" : i < step ? "bg-emerald-100 text-emerald-800" : "bg-slate-100"
                }`}
              >
                {i + 1}. {label}
              </span>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

          {step === 0 && (
            <div className="grid gap-3">
              <label className="text-sm font-medium">Source SQL connection</label>
              <select
                className="select"
                value={sourceConnId}
                onChange={(e) => setSourceConnId(e.target.value ? Number(e.target.value) : "")}
              >
                <option value="">Select…</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.serverName}/{c.databaseName})
                  </option>
                ))}
              </select>
            </div>
          )}

          {step === 1 && (
            <div className="grid gap-3">
              <input className="input" placeholder="Search tables…" value={sourceSearch} onChange={(e) => setSourceSearch(e.target.value)} />
              <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
                {filteredSource.map((o) => (
                  <button
                    key={`${o.schemaName}.${o.objectName}`}
                    type="button"
                    className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-sm ${
                      selectedSource?.objectName === o.objectName && selectedSource.schemaName === o.schemaName
                        ? "bg-blue-50"
                        : "hover:bg-slate-50"
                    }`}
                    onClick={() => setSelectedSource(o)}
                  >
                    {o.schemaName}.{o.objectName} <span className="text-slate-400">({o.objectType})</span>
                  </button>
                ))}
              </div>
              {preview && (
                <div className="overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100">
                      <tr>
                        {preview.columns.map((c) => (
                          <th key={c} className="px-2 py-1 text-left">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.slice(0, 5).map((row, i) => (
                        <tr key={i} className="border-t">
                          {preview.columns.map((c) => (
                            <td key={c} className="px-2 py-1">
                              {String(row[c] ?? "")}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="grid gap-3">
              <label className="text-sm font-medium">Destination SQL connection</label>
              <select
                className="select"
                value={destConnId}
                onChange={(e) => {
                  setDestConnId(e.target.value ? Number(e.target.value) : "")
                  setDestObjects([])
                }}
              >
                <option value="">Select…</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.serverName}/{c.databaseName})
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-secondary w-fit text-xs" onClick={() => void loadDestObjects()}>
                Load destination tables
              </button>
              <input className="input" placeholder="Search…" value={destSearch} onChange={(e) => setDestSearch(e.target.value)} />
              <div className="max-h-48 overflow-auto rounded-lg border border-slate-200">
                {filteredDest.map((o) => (
                  <button
                    key={`d-${o.schemaName}.${o.objectName}`}
                    type="button"
                    className="block w-full border-b px-3 py-2 text-left text-sm hover:bg-slate-50"
                    onClick={() => {
                      setDestSchema(o.schemaName)
                      setDestTable(o.objectName)
                    }}
                  >
                    {o.schemaName}.{o.objectName}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input className="input" placeholder="Schema" value={destSchema} onChange={(e) => setDestSchema(e.target.value)} />
                <input className="input" placeholder="Table" value={destTable} onChange={(e) => setDestTable(e.target.value)} />
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-100">
                  <tr>
                    <th className="px-2 py-2">Source</th>
                    <th className="px-2 py-2">→</th>
                    <th className="px-2 py-2">Destination</th>
                    <th className="px-2 py-2">Transform</th>
                    <th className="px-2 py-2">Ignore</th>
                  </tr>
                </thead>
                <tbody>
                  {mappings.map((m, idx) => (
                    <tr key={m.sourceColumn} className="border-t">
                      <td className="px-2 py-1">{m.sourceColumn}</td>
                      <td className="px-2 py-1">→</td>
                      <td className="px-2 py-1">
                        <select
                          className="select py-1 text-xs"
                          value={m.destinationColumn ?? ""}
                          onChange={(e) => {
                            const next = [...mappings]
                            next[idx] = { ...m, destinationColumn: e.target.value || null, autoMapped: false }
                            setMappings(next)
                          }}
                        >
                          <option value="">—</option>
                          {destColumns.map((d) => (
                            <option key={d.columnName} value={d.columnName}>
                              {d.columnName}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1">
                        <select
                          className="select py-1 text-xs"
                          value={m.transformRule}
                          onChange={(e) => {
                            const next = [...mappings]
                            next[idx] = { ...m, transformRule: e.target.value }
                            setMappings(next)
                          }}
                        >
                          {["none", "trim", "uppercase", "lowercase", "date", "number", "boolean"].map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-1 text-center">
                        <input
                          type="checkbox"
                          checked={m.ignore}
                          onChange={(e) => {
                            const next = [...mappings]
                            next[idx] = { ...m, ignore: e.target.checked }
                            setMappings(next)
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {step === 4 && (
            <div className="grid gap-3">
              <input className="input" placeholder="Dataflow name" value={name} onChange={(e) => setName(e.target.value)} />
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Company ID</label>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    placeholder="e.g. 1"
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value === "" ? "" : Number(e.target.value))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Dataset ID</label>
                  <input
                    className="input"
                    placeholder="e.g. billboard"
                    value={datasetId}
                    onChange={(e) => setDatasetId(e.target.value)}
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Company ID and Dataset ID are written into the destination table on insert (e.g. TrackingItemsTbl).
              </p>
              <select className="select" value={importMode} onChange={(e) => setImportMode(e.target.value as typeof importMode)}>
                <option value="upsert">Upsert</option>
                <option value="insert">Insert only</option>
                <option value="update">Update only</option>
              </select>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Destination match key field(s)
                </label>
                <input
                  className="input"
                  placeholder="e.g. UniqueId or UniqueId, CompanyId"
                  value={matchKeys}
                  onChange={(e) => setMatchKeys(e.target.value)}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Comma-separated destination column names used to match existing rows.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={doNotOverwriteWithBlank} onChange={(e) => setDoNotOverwriteWithBlank(e.target.checked)} />
                Do not overwrite with blank
              </label>
              <select className="select" value={scheduleType} onChange={(e) => setScheduleType(e.target.value as typeof scheduleType)}>
                <option value="manual">Manual</option>
                <option value="interval">Interval</option>
              </select>
              {scheduleType === "interval" && (
                <input
                  className="input"
                  type="number"
                  min={1}
                  value={intervalHours}
                  onChange={(e) => setIntervalHours(Number(e.target.value))}
                  placeholder="Hours"
                />
              )}
            </div>
          )}

          {step === 5 && (
            <div className="space-y-2 text-sm">
              <p>
                <strong>Name:</strong> {name || "Dataflow"}
              </p>
              <p>
                <strong>Source:</strong> {selectedSource?.schemaName}.{selectedSource?.objectName}
              </p>
              <p>
                <strong>Destination:</strong> {destSchema}.{destTable}
              </p>
              <p>
                <strong>Company / Dataset:</strong> {companyId || "—"} / {datasetId || "—"}
              </p>
              <p>
                <strong>Mode:</strong> {importMode} — Match key: {matchKeys}
              </p>
              <p>
                <strong>Mappings:</strong> {mappings.filter((m) => m.destinationColumn && !m.ignore).length} columns
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 px-5 py-4">
          <button type="button" className="btn btn-secondary" disabled={step === 0 || busy} onClick={() => setStep((s) => s - 1)}>
            Back
          </button>
          <div className="flex gap-2">
            {step < STEPS.length - 1 ? (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void nextStep()}>
                {busy ? "…" : "Next"}
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void save(false)}>
                  Save
                </button>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save(true)}>
                  Save & run
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
