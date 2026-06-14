export type Connection = {
  id: number
  name: string
  serverName: string
  databaseName: string
  username: string | null
  authType: "sql" | "windows"
  encryptConnection: boolean
  trustServerCertificate: boolean
  isActive: boolean
  hasPassword: boolean
}

export type ConnectionForm = {
  id?: number
  name: string
  serverName: string
  databaseName: string
  username: string
  password: string
  authType: "sql" | "windows"
  encryptConnection: boolean
  trustServerCertificate: boolean
  isActive: boolean
}

export type SourceObject = {
  schemaName: string
  objectName: string
  objectType: string
}

export type ColumnMapping = {
  sourceColumn: string
  sourceDataType: string
  destinationColumn: string | null
  destinationDataType: string
  autoMapped: boolean
  required: boolean
  defaultValue: string | null
  transformRule: string
  ignore: boolean
}

export type DataflowItem = {
  Id: number
  Name: string
  SourceConnectionName: string
  DestinationConnectionName: string
  SourceSchemaName: string
  SourceTableName: string
  DestinationSchemaName: string
  DestinationTableName: string
  ScheduleType: string
  IntervalHours: number | null
  IsActive: boolean | number
  IsRunning: boolean | number
  LastRunAt: string | null
  LastRunStatus: string | null
  LastRunInserted: number | null
  LastRunUpdated: number | null
  LastRunSkipped: number | null
  LastRunErrors: number | null
}

export type RunLog = {
  Id: number
  Status: string
  StartedAt: string | null
  FinishedAt: string | null
  TotalRows: number
  ProcessedRows?: number
  InsertedRows: number
  UpdatedRows: number
  SkippedRows: number
  ErrorRows: number
  ErrorMessage: string | null
  TriggeredBy: string
  DurationSeconds: number | null
}

export type RunLogDetail = {
  Id: number
  RowNumber: number
  Status: string
  MatchKeyValue: string | null
  ErrorMessage: string | null
  SourceRowJson: string | null
}

export type DestColumn = {
  columnName: string
  sqlDataType: string
  fieldDataType?: string
  isIdentity?: boolean
  isComputed?: boolean
}
