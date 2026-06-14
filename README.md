# Billboard Dataflow — SQL to SQL

Standalone service for transferring data between two SQL Server databases. Built from the MainTracking `dataflows` module, designed for generic **SQL → SQL** scenarios (not limited to `TrackingItemsTbl`).

## Features

- SQL Server connection management (SQL Auth and Windows Auth)
- Source table/view and destination table selection
- Column mapping with auto-map
- Import modes: `insert`, `update`, `upsert`
- Match keys for identifying existing rows
- Column transforms (trim, uppercase, date, number, …)
- Manual or scheduled runs (interval / daily)
- Full run logs (inserted / updated / skipped / errors)

## Prerequisites

- Node.js 20+
- SQL Server (for meta DB and source/destination connections)

## Setup

```bash
cd C:\Projects\BillboardDataflow
npm install
npm install --prefix frontend
copy .env.example .env
# Set META_DB_CONNECTION_STRING in .env
npm run dev:all
```

- **API:** http://localhost:4100
- **UI:** http://localhost:5173

## Project structure

```
src/                       # Backend (Express + dataflow engine)
frontend/src/              # React UI (Vite + Tailwind)
```

## Main API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Service status |
| GET/POST | `/api/dataflows/connections` | List / create connections |
| POST | `/api/dataflows/connections/test` | Test connection |
| GET | `/api/dataflows/source-objects?connectionId=1` | Source tables/views |
| GET | `/api/dataflows/destination-columns?connectionId=2&tableName=Products` | Destination columns |
| POST | `/api/dataflows/auto-map` | Auto-map columns |
| GET/POST | `/api/dataflows` | List / create dataflows |
| POST | `/api/dataflows/:id/run` | Run dataflow |
| GET | `/api/dataflows/:id/logs` | Run history |

## Example: create a dataflow

```json
POST /api/dataflows
{
  "name": "Products Sync",
  "sourceConnectionId": 1,
  "destinationConnectionId": 2,
  "sourceSchemaName": "dbo",
  "sourceTableName": "ProductsSrc",
  "destinationSchemaName": "dbo",
  "destinationTableName": "Products",
  "mappings": [
    {
      "sourceColumn": "ProductId",
      "sourceDataType": "int",
      "destinationColumn": "ProductId",
      "destinationDataType": "int",
      "autoMapped": true,
      "required": true,
      "defaultValue": null,
      "transformRule": "none",
      "ignore": false
    }
  ],
  "matchRule": {
    "importMode": "upsert",
    "matchKeys": ["ProductId"],
    "doNotOverwriteWithBlank": true,
    "updateOnlyMappedFields": true,
    "insertWhenNoMatch": true,
    "skipWhenMatchKeyMissing": true,
    "logMissingMatchKeyAsError": false
  },
  "schedule": {
    "scheduleType": "manual",
    "intervalHours": null,
    "startTime": null,
    "weeklyDays": null,
    "isActive": true
  }
}
```

## Differences from MainTracking

| MainTracking | BillboardDataflow |
|---|---|
| Fixed destination: `TrackingItemsTbl` | Any SQL table |
| Source connection only | Source + destination connections |
| Tied to Dataset/Company | Standalone |
| Firebase Auth | No auth (can be added) |

## Environment variables

| Variable | Description |
|---|---|
| `PORT` | API port (default: 4100) |
| `META_DB_CONNECTION_STRING` | SQL Server connection for meta DB |
| `DATAFLOW_ENCRYPTION_KEY` | Encryption key for stored connection passwords |
| `DATAFLOW_SCHEDULER_MS` | Scheduler interval in ms (default: 60000) |

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Backend only |
| `npm run dev:web` | Frontend only |
| `npm run dev:all` | Backend + frontend |
| `npm run build:all` | Build both |
