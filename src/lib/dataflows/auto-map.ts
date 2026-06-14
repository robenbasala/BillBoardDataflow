import type { ColumnMappingRow } from "./types.js"

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "")
}

export function autoMapColumns(
  sourceColumns: { name: string; dataType: string }[],
  destColumns: { columnName: string; sqlDataType: string }[],
  existing?: ColumnMappingRow[]
): ColumnMappingRow[] {
  const destByNorm = new Map<string, { columnName: string; sqlDataType: string }>()
  for (const d of destColumns) {
    destByNorm.set(normKey(d.columnName), d)
  }

  const manualBySource = new Map<string, ColumnMappingRow>()
  for (const m of existing ?? []) {
    if (m.sourceColumn && !m.autoMapped) {
      manualBySource.set(m.sourceColumn.toLowerCase(), m)
    }
  }

  return sourceColumns.map((src) => {
    const manual = manualBySource.get(src.name.toLowerCase())
    if (manual) return { ...manual, sourceDataType: src.dataType }

    const dest = destByNorm.get(normKey(src.name))

    if (!dest) {
      return {
        sourceColumn: src.name,
        sourceDataType: src.dataType,
        destinationColumn: null,
        destinationDataType: "",
        autoMapped: false,
        required: false,
        defaultValue: null,
        transformRule: "none",
        ignore: false,
      }
    }

    return {
      sourceColumn: src.name,
      sourceDataType: src.dataType,
      destinationColumn: dest.columnName,
      destinationDataType: dest.sqlDataType,
      autoMapped: true,
      required: false,
      defaultValue: null,
      transformRule: "none",
      ignore: false,
    }
  })
}
