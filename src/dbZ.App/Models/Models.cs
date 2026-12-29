using System.Text.Json.Serialization;

namespace dbZ.Models;

public sealed class ConnectionProfile
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Name { get; set; } = "";
    public string Group { get; set; } = "";
    public bool Starred { get; set; }
    public string Color { get; set; } = "#3b82f6";
    public string Engine { get; set; } = "postgres"; // "postgres" | "mssql"
    public string Host { get; set; } = "localhost";
    public int Port { get; set; } = 5432;
    public string Database { get; set; } = "postgres";
    public string Username { get; set; } = "postgres";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Password { get; set; }
    public string? EncryptedPassword { get; set; }
    public bool HasPassword { get; set; }
    public bool UseWindowsAuth { get; set; }
    public string SslMode { get; set; } = "Prefer"; // Disable | Prefer | Require | VerifyFull
    public bool Encrypt { get; set; } = true;
    public bool TrustServerCertificate { get; set; } = true;
    public bool UseSsh { get; set; }
    public string SshHost { get; set; } = "";
    public int SshPort { get; set; } = 22;
    public string SshUser { get; set; } = "";
    public string SshKeyPath { get; set; } = "";
    /// <summary>Parola ya da anahtar parolası; arayüze gönderilmez.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SshPassword { get; set; }
    public string? EncryptedSshPassword { get; set; }
    public bool HasSshPassword { get; set; }
    /// <summary>İlk bağlantıda kaydedilen sunucu anahtarı parmak izi.</summary>
    public string SshHostKey { get; set; } = "";
    /// <summary>Yalnızca kaydetme / test isteğinde: kayıtlı anahtarı unut.</summary>
    public bool ForgetSshHostKey { get; set; }
    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
    public DateTimeOffset? LastConnectedAt { get; set; }

    /// <summary>Aynı profilin tünelin yerel ucuna bağlanan kopyası.</summary>
    public ConnectionProfile Through(string host, int port)
    {
        var copy = (ConnectionProfile)MemberwiseClone();
        copy.Host = host;
        copy.Port = port;
        return copy;
    }

    public ConnectionProfile ToPublicDto() => new()
    {
        Id = Id,
        Name = Name,
        Group = Group,
        Starred = Starred,
        Color = Color,
        Engine = Engine,
        Host = Host,
        Port = Port,
        Database = Database,
        Username = Username,
        Password = null,
        EncryptedPassword = null,
        HasPassword = !string.IsNullOrEmpty(EncryptedPassword) || !string.IsNullOrEmpty(Password),
        UseWindowsAuth = UseWindowsAuth,
        SslMode = SslMode,
        Encrypt = Encrypt,
        TrustServerCertificate = TrustServerCertificate,
        UseSsh = UseSsh,
        SshHost = SshHost,
        SshPort = SshPort,
        SshUser = SshUser,
        SshKeyPath = SshKeyPath,
        HasSshPassword = !string.IsNullOrEmpty(EncryptedSshPassword) || !string.IsNullOrEmpty(SshPassword),
        SshHostKey = SshHostKey,
        CreatedAt = CreatedAt,
        LastConnectedAt = LastConnectedAt,
    };
}

public sealed class ConnectionTestResult
{
    public bool Ok { get; set; }
    public string? ServerVersion { get; set; }
    public string? CurrentDatabase { get; set; }
    public string? CurrentUser { get; set; }
    public long LatencyMs { get; set; }
    public string? Error { get; set; }
}

public sealed class DatabaseInfo
{
    public string Name { get; set; } = "";
    public long? SizeBytes { get; set; }
    public bool IsDefault { get; set; }
}

public sealed class SchemaInfo
{
    public string Name { get; set; } = "";
    public int TableCount { get; set; }
    public int ViewCount { get; set; }
}

public sealed class DbObjectInfo
{
    public string Kind { get; set; } = "table"; // table | view | matview | procedure | function
    public string Schema { get; set; } = "";
    public string Name { get; set; } = "";
    public long? EstimatedRows { get; set; }
    public long? SizeBytes { get; set; }
    public string? Comment { get; set; }
}

public sealed class ColumnInfo
{
    public int Ordinal { get; set; }
    public string Name { get; set; } = "";
    public string DataType { get; set; } = "";
    public string RawType { get; set; } = "";
    public bool IsNullable { get; set; }
    public string? DefaultValue { get; set; }
    public bool IsPrimaryKey { get; set; }
    public bool IsIdentity { get; set; }
    /// <summary>Hesaplanan sütun; değer yazılamaz.</summary>
    public bool IsComputed { get; set; }
    public bool IsForeignKey { get; set; }
    public string? ForeignSchema { get; set; }
    public string? ForeignTable { get; set; }
    public string? ForeignColumn { get; set; }
    public int? MaxLength { get; set; }
    public int? Precision { get; set; }
    public int? Scale { get; set; }
    public string? Comment { get; set; }
}

public sealed class IndexInfo
{
    public string Name { get; set; } = "";
    public bool IsUnique { get; set; }
    public bool IsPrimary { get; set; }
    public string Type { get; set; } = "";
    public List<string> Columns { get; set; } = [];
    public string? Definition { get; set; }
}

public sealed class ForeignKeyInfo
{
    public string Name { get; set; } = "";
    public string FromSchema { get; set; } = "";
    public string FromTable { get; set; } = "";
    public string FromColumn { get; set; } = "";
    public string ToSchema { get; set; } = "";
    public string ToTable { get; set; } = "";
    public string ToColumn { get; set; } = "";
    public string? OnDelete { get; set; }
    public string? OnUpdate { get; set; }
}

public sealed class TableStructure
{
    public string Schema { get; set; } = "";
    public string Table { get; set; } = "";
    public string Kind { get; set; } = "table";
    public long? RowCount { get; set; }
    public long? TotalSizeBytes { get; set; }
    public long? DataSizeBytes { get; set; }
    public long? IndexSizeBytes { get; set; }
    public List<ColumnInfo> Columns { get; set; } = [];
    public List<IndexInfo> Indexes { get; set; } = [];
    public List<ForeignKeyInfo> ForeignKeys { get; set; } = [];
    public string Ddl { get; set; } = "";
}

public sealed class DiagramTable
{
    public string Schema { get; set; } = "";
    public string Name { get; set; } = "";
    public long? EstimatedRows { get; set; }
    public List<ColumnInfo> Columns { get; set; } = [];
}

public sealed class SchemaDiagram
{
    public string Schema { get; set; } = "";
    public List<DiagramTable> Tables { get; set; } = [];
    public List<ForeignKeyInfo> Relations { get; set; } = [];
}

public sealed class ResultColumn
{
    public string Name { get; set; } = "";
    public string DataType { get; set; } = "";
    public bool IsNumeric { get; set; }
    public bool IsBoolean { get; set; }
    public bool IsJson { get; set; }
    public bool IsDate { get; set; }
    public bool IsBinary { get; set; }
}

public sealed class QueryResult
{
    public string RequestId { get; set; } = "";
    public bool Ok { get; set; } = true;
    public List<ResultColumn> Columns { get; set; } = [];
    public List<object?[]> Rows { get; set; } = [];
    public int RowCount { get; set; }
    public long? TotalCount { get; set; }
    public int AffectedRows { get; set; } = -1;
    public long ElapsedMs { get; set; }
    public bool Truncated { get; set; }
    public bool Cancelled { get; set; }
    public string? StatementType { get; set; }
    public List<string> Messages { get; set; } = [];
    public string? Error { get; set; }
    public int? ErrorLine { get; set; }
    public int? ErrorPosition { get; set; }
}

public sealed class SortSpec
{
    public string Column { get; set; } = "";
    public string Dir { get; set; } = "ASC"; // ASC | DESC
}

public sealed class TableDataRequest
{
    public string ConnectionId { get; set; } = "";
    public string Database { get; set; } = "";
    public string Schema { get; set; } = "";
    public string Table { get; set; } = "";
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 250;
    public string? OrderBy { get; set; }
    public string? OrderDir { get; set; } // ASC | DESC
    public List<SortSpec>? Sorts { get; set; }
    public string? Filter { get; set; } // raw WHERE predicate
    public string? RequestId { get; set; }
}

public sealed class RowUpdateOp
{
    public Dictionary<string, object?> Keys { get; set; } = [];
    public Dictionary<string, object?> Values { get; set; } = [];
}

public sealed class DataChangesRequest
{
    public string ConnectionId { get; set; } = "";
    public string Database { get; set; } = "";
    public string Schema { get; set; } = "";
    public string Table { get; set; } = "";
    public List<Dictionary<string, object?>> Inserts { get; set; } = [];
    public List<RowUpdateOp> Updates { get; set; } = [];
    public List<Dictionary<string, object?>> Deletes { get; set; } = [];
}

public sealed class DataChangesResult
{
    public bool Ok { get; set; }
    public int Inserted { get; set; }
    public int Updated { get; set; }
    public int Deleted { get; set; }
    public long ElapsedMs { get; set; }
    public string? Error { get; set; }
    public string? PreviewSql { get; set; }
}

public sealed class HistoryEntry
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string ConnectionId { get; set; } = "";
    public string ConnectionName { get; set; } = "";
    public string Engine { get; set; } = "";
    public string Database { get; set; } = "";
    public string Sql { get; set; } = "";
    public bool Ok { get; set; }
    public int RowCount { get; set; }
    public long ElapsedMs { get; set; }
    public string? Error { get; set; }
    public DateTimeOffset ExecutedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class SavedQuery
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string Name { get; set; } = "";
    public string? ConnectionId { get; set; }
    public string? Engine { get; set; }
    public string? Database { get; set; }
    public string Sql { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; } = DateTimeOffset.UtcNow;
}

public sealed class CompletionItem
{
    public string Schema { get; set; } = "";
    public string Table { get; set; } = "";
    public string Kind { get; set; } = "table";
    public List<string> Columns { get; set; } = [];
}
