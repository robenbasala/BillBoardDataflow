import { useEffect, useState } from "react"
import { apiGet } from "./api"
import { ConnectionsPanel } from "./components/ConnectionsPanel"
import { DataflowsPanel } from "./components/DataflowsPanel"

type Tab = "dataflows" | "connections"

export default function App() {
  const [tab, setTab] = useState<Tab>("dataflows")
  const [health, setHealth] = useState<string>("…")

  useEffect(() => {
    void apiGet<{ ok: boolean; service: string }>("/health")
      .then((d) => setHealth(d.ok ? "Connected" : "Error"))
      .catch(() => setHealth("Offline"))
  }, [])

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Billboard Dataflow</h1>
            <p className="text-sm text-slate-500">SQL → SQL Data Transfer</p>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">
            API: {health}
          </span>
        </div>
        <nav className="mx-auto flex max-w-6xl gap-1 px-4 pb-3">
          <button
            type="button"
            className={`rounded-lg px-4 py-2 text-sm font-medium ${
              tab === "dataflows" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
            onClick={() => setTab("dataflows")}
          >
            Dataflows
          </button>
          <button
            type="button"
            className={`rounded-lg px-4 py-2 text-sm font-medium ${
              tab === "connections" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
            }`}
            onClick={() => setTab("connections")}
          >
            Connections
          </button>
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        {tab === "dataflows" ? <DataflowsPanel /> : <ConnectionsPanel />}
      </main>
    </div>
  )
}
