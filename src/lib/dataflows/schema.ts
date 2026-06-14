import type { ConnectionPool } from "mssql"

async function upgradeLegacyDataflowSchema(pool: ConnectionPool): Promise<void> {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DestinationConnectionId') IS NULL
      ALTER TABLE dbo.DataflowDefinitions ADD DestinationConnectionId INT NULL;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DestinationSchemaName') IS NULL
      ALTER TABLE dbo.DataflowDefinitions ADD DestinationSchemaName NVARCHAR(128) NULL;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DestinationConnectionId') IS NOT NULL
      UPDATE dbo.DataflowDefinitions
      SET DestinationConnectionId = SourceConnectionId
      WHERE DestinationConnectionId IS NULL;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DestinationSchemaName') IS NOT NULL
      UPDATE dbo.DataflowDefinitions
      SET DestinationSchemaName = N'dbo'
      WHERE DestinationSchemaName IS NULL
         OR LTRIM(RTRIM(DestinationSchemaName)) = N'';
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowConnections', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowConnections', N'CompanyId') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM sys.default_constraints dc
         INNER JOIN sys.columns c
           ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
         WHERE dc.parent_object_id = OBJECT_ID(N'dbo.DataflowConnections')
           AND c.name = N'CompanyId'
       )
      ALTER TABLE dbo.DataflowConnections
        ADD CONSTRAINT DF_BillboardDF_Conn_CompanyId DEFAULT 0 FOR CompanyId;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'CompanyId') IS NULL
      ALTER TABLE dbo.DataflowDefinitions ADD CompanyId INT NULL;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DatasetId') IS NULL
      ALTER TABLE dbo.DataflowDefinitions ADD DatasetId NVARCHAR(64) NULL;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'CompanyId') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM sys.default_constraints dc
         INNER JOIN sys.columns c
           ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
         WHERE dc.parent_object_id = OBJECT_ID(N'dbo.DataflowDefinitions')
           AND c.name = N'CompanyId'
       )
      ALTER TABLE dbo.DataflowDefinitions
        ADD CONSTRAINT DF_BillboardDF_Def_CompanyId DEFAULT 0 FOR CompanyId;
  `)

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NOT NULL
       AND COL_LENGTH(N'dbo.DataflowDefinitions', N'DatasetId') IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM sys.default_constraints dc
         INNER JOIN sys.columns c
           ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
         WHERE dc.parent_object_id = OBJECT_ID(N'dbo.DataflowDefinitions')
           AND c.name = N'DatasetId'
       )
      ALTER TABLE dbo.DataflowDefinitions
        ADD CONSTRAINT DF_BillboardDF_Def_DatasetId DEFAULT N'billboard' FOR DatasetId;
  `)
}

export async function ensureDataflowSchema(pool: ConnectionPool): Promise<void> {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowConnections', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.DataflowConnections (
        Id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        Name NVARCHAR(200) NOT NULL,
        ServerName NVARCHAR(256) NOT NULL,
        DatabaseName NVARCHAR(128) NOT NULL,
        Username NVARCHAR(128) NULL,
        EncryptedPassword NVARCHAR(MAX) NULL,
        AuthType NVARCHAR(32) NOT NULL DEFAULT N'sql',
        EncryptConnection BIT NOT NULL DEFAULT 1,
        TrustServerCertificate BIT NOT NULL DEFAULT 0,
        IsActive BIT NOT NULL DEFAULT 1,
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CreatedBy NVARCHAR(128) NULL,
        UpdatedAt DATETIME2 NULL,
        UpdatedBy NVARCHAR(128) NULL
      );
      CREATE INDEX IX_DataflowConnections_Active ON dbo.DataflowConnections (IsActive, Name);
    END

    IF OBJECT_ID(N'dbo.DataflowDefinitions', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.DataflowDefinitions (
        Id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        Name NVARCHAR(200) NOT NULL,
        SourceConnectionId INT NOT NULL,
        DestinationConnectionId INT NOT NULL,
        SourceSchemaName NVARCHAR(128) NOT NULL,
        SourceTableName NVARCHAR(128) NOT NULL,
        SourceObjectType NVARCHAR(16) NOT NULL DEFAULT N'Table',
        DestinationSchemaName NVARCHAR(128) NOT NULL DEFAULT N'dbo',
        DestinationTableName NVARCHAR(128) NOT NULL,
        CompanyId INT NULL,
        DatasetId NVARCHAR(64) NULL,
        MappingJson NVARCHAR(MAX) NOT NULL,
        MatchRuleJson NVARCHAR(MAX) NOT NULL,
        ImportMode NVARCHAR(32) NOT NULL DEFAULT N'upsert',
        DoNotOverwriteWithBlank BIT NOT NULL DEFAULT 1,
        ScheduleType NVARCHAR(32) NOT NULL DEFAULT N'manual',
        IntervalHours INT NULL,
        StartTime NVARCHAR(16) NULL,
        WeeklyDaysJson NVARCHAR(64) NULL,
        LastRunAt DATETIME2 NULL,
        NextRunAt DATETIME2 NULL,
        IsActive BIT NOT NULL DEFAULT 1,
        IsRunning BIT NOT NULL DEFAULT 0,
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CreatedBy NVARCHAR(128) NULL,
        UpdatedAt DATETIME2 NULL,
        UpdatedBy NVARCHAR(128) NULL,
        CONSTRAINT FK_DataflowDefinitions_SourceConnection
          FOREIGN KEY (SourceConnectionId) REFERENCES dbo.DataflowConnections (Id),
        CONSTRAINT FK_DataflowDefinitions_DestinationConnection
          FOREIGN KEY (DestinationConnectionId) REFERENCES dbo.DataflowConnections (Id)
      );
      CREATE INDEX IX_DataflowDefinitions_Active ON dbo.DataflowDefinitions (IsActive, Name);
    END

    IF OBJECT_ID(N'dbo.DataflowRunLogs', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.DataflowRunLogs (
        Id INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        DataflowDefinitionId INT NOT NULL,
        TriggeredBy NVARCHAR(32) NOT NULL,
        TriggeredByUser NVARCHAR(128) NULL,
        StartedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        FinishedAt DATETIME2 NULL,
        DurationSeconds INT NULL,
        Status NVARCHAR(32) NOT NULL DEFAULT N'Running',
        TotalRows INT NOT NULL DEFAULT 0,
        ProcessedRows INT NOT NULL DEFAULT 0,
        InsertedRows INT NOT NULL DEFAULT 0,
        UpdatedRows INT NOT NULL DEFAULT 0,
        SkippedRows INT NOT NULL DEFAULT 0,
        ErrorRows INT NOT NULL DEFAULT 0,
        ErrorMessage NVARCHAR(MAX) NULL,
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_DataflowRunLogs_Definition
          FOREIGN KEY (DataflowDefinitionId) REFERENCES dbo.DataflowDefinitions (Id) ON DELETE CASCADE
      );
      CREATE INDEX IX_DataflowRunLogs_Definition ON dbo.DataflowRunLogs (DataflowDefinitionId, StartedAt DESC);
    END

    IF OBJECT_ID(N'dbo.DataflowRunLogDetails', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.DataflowRunLogDetails (
        Id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        RunLogId INT NOT NULL,
        RowNumber INT NOT NULL,
        Status NVARCHAR(32) NOT NULL,
        ActionType NVARCHAR(32) NULL,
        MatchKeyValue NVARCHAR(500) NULL,
        ErrorMessage NVARCHAR(MAX) NULL,
        SourceRowJson NVARCHAR(MAX) NULL,
        DestinationRowJson NVARCHAR(MAX) NULL,
        CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
        CONSTRAINT FK_DataflowRunLogDetails_RunLog
          FOREIGN KEY (RunLogId) REFERENCES dbo.DataflowRunLogs (Id) ON DELETE CASCADE
      );
      CREATE INDEX IX_DataflowRunLogDetails_Run ON dbo.DataflowRunLogDetails (RunLogId, Status);
    END
  `)

  await upgradeLegacyDataflowSchema(pool)
}

export async function ensureDestinationStaging(pool: ConnectionPool): Promise<void> {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.DataflowMergeStaging', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.DataflowMergeStaging (
        RunLogId INT NOT NULL,
        RowNumber INT NOT NULL,
        MatchKeyValue NVARCHAR(500) NULL,
        SourceRowJson NVARCHAR(MAX) NULL,
        MappedJson NVARCHAR(MAX) NOT NULL,
        CONSTRAINT PK_DataflowMergeStaging PRIMARY KEY (RunLogId, RowNumber)
      );
      CREATE INDEX IX_DataflowMergeStaging_RunLog ON dbo.DataflowMergeStaging (RunLogId);
    END
  `)
}
