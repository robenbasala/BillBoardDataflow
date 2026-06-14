export type DataflowAuthType = "sql" | "windows"

export type DataflowScheduleType =
  | "manual"
  | "interval"
  | "daily"
  | "weekly"

export type DataflowImportMode = "insert" | "update" | "upsert"

export type ColumnTransformRule =
  | "none"
  | "trim"
  | "uppercase"
  | "lowercase"
  | "date"
  | "number"
  | "boolean"
  | "static_default"
  | "blank_to_default"
  | "skip_blank_overwrite"

export type ColumnMappingRow = {
  sourceColumn: string
  sourceDataType: string
  destinationColumn: string | null
  destinationDataType: string
  autoMapped: boolean
  required: boolean
  defaultValue: string | null
  transformRule: ColumnTransformRule
  ignore: boolean
}

export type MatchRuleConfig = {
  importMode: DataflowImportMode
  matchKeys: string[]
  doNotOverwriteWithBlank: boolean
  updateOnlyMappedFields: boolean
  insertWhenNoMatch: boolean
  skipWhenMatchKeyMissing: boolean
  logMissingMatchKeyAsError: boolean
}

export type ScheduleConfig = {
  scheduleType: DataflowScheduleType
  intervalHours: number | null
  startTime: string | null
  weeklyDays: number[] | null
  isActive: boolean
}

export type DataflowConnectionDto = {
  id: number
  name: string
  serverName: string
  databaseName: string
  username: string | null
  authType: DataflowAuthType
  encryptConnection: boolean
  trustServerCertificate: boolean
  isActive: boolean
  createdAt: string
  updatedAt: string | null
  hasPassword: boolean
}

export type DataflowDefinitionSummary = {
  id: number
  name: string
  sourceConnectionId: number
  sourceConnectionName: string
  destinationConnectionId: number
  destinationConnectionName: string
  sourceSchemaName: string
  sourceTableName: string
  sourceObjectType: string
  destinationSchemaName: string
  destinationTableName: string
  scheduleType: DataflowScheduleType
  intervalHours: number | null
  isActive: boolean
  isRunning: boolean
  lastRunAt: string | null
  nextRunAt: string | null
  lastRunStatus: string | null
  lastRunInserted: number | null
  lastRunUpdated: number | null
  lastRunSkipped: number | null
  lastRunErrors: number | null
}

export type DataflowRunLogSummary = {
  id: number
  dataflowDefinitionId: number
  dataflowName: string
  triggeredBy: string
  triggeredByUser: string | null
  startedAt: string
  finishedAt: string | null
  durationSeconds: number | null
  status: string
  totalRows: number
  insertedRows: number
  updatedRows: number
  skippedRows: number
  errorRows: number
  errorMessage: string | null
}

export type DataflowRunLogDetailRow = {
  id: number
  rowNumber: number
  status: string
  actionType: string | null
  matchKeyValue: string | null
  errorMessage: string | null
  sourceRowJson: string | null
  destinationRowJson: string | null
  createdAt: string
}
