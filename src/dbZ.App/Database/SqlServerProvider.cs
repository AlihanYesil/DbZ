using System.Diagnostics;
using System.Text;
using Microsoft.Data.SqlClient;
using dbZ.Models;

namespace dbZ.Database;

public sealed class SqlServerProvider : IDatabaseProvider
{
    private static string BuildConnectionString(ConnectionProfile p, string? databaseOverride = null)
    {
        var dataSource = p.Host.Contains('\\')
            ? p.Host
            : $"{p.Host},{(p.Port > 0 ? p.Port : 1433)}";

        var builder = new SqlConnectionStringBuilder
        {
            DataSource = dataSource,
            InitialCatalog = !string.IsNullOrWhiteSpace(databaseOverride)
                ? databaseOverride
                : (string.IsNullOrWhiteSpace(p.Database) ? "master" : p.Database),
            Pooling = true,
            MinPoolSize = 0,
            MaxPoolSize = 10,
            ConnectTimeout = 10,
            Encrypt = p.Encrypt,
            TrustServerCertificate = p.TrustServerCertificate,
            ApplicationName = "dbZ",
        };

        if (p.UseWindowsAuth)
        {
            builder.IntegratedSecurity = true;
        }
        else
        {
            builder.IntegratedSecurity = false;
            builder.UserID = p.Username;
            builder.Password = p.Password ?? "";
        }

        return builder.ConnectionString;
    }

    private static string QuoteIdent(string ident) => $"[{ident.Replace("]", "]]")}]";

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await using var conn = new SqlConnection(BuildConnectionString(profile));
            await conn.OpenAsync(ct);
            await using var cmd = new SqlCommand("SELECT @@VERSION, DB_NAME(), SUSER_SNAME()", conn);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            string? ver = null, db = null, user = null;
            if (await r.ReadAsync(ct))
            {
                ver = r.GetString(0).Split('\n')[0].Trim();
                db = r.IsDBNull(1) ? null : r.GetString(1);
                user = r.IsDBNull(2) ? null : r.GetString(2);
            }
            sw.Stop();
            return new ConnectionTestResult
            {
                Ok = true,
                ServerVersion = ver,
                CurrentDatabase = db,
                CurrentUser = user,
                LatencyMs = sw.ElapsedMilliseconds,
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new ConnectionTestResult
            {
                Ok = false,
                LatencyMs = sw.ElapsedMilliseconds,
                Error = ex.Message,
            };
        }
    }

    public async Task<List<DatabaseInfo>> ListDatabasesAsync(ConnectionProfile profile, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT d.name,
                   SUM(CAST(mf.size AS bigint)) * 8192 AS size_bytes
            FROM sys.databases d
            LEFT JOIN sys.master_files mf ON mf.database_id = d.database_id
            WHERE d.state = 0
            GROUP BY d.name
            ORDER BY d.name;
            """;
        var list = new List<DatabaseInfo>();
        await using var cmd = new SqlCommand(sql, conn);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var name = r.GetString(0);
            list.Add(new DatabaseInfo
            {
                Name = name,
                SizeBytes = r.IsDBNull(1) ? null : r.GetInt64(1),
                IsDefault = string.Equals(name, profile.Database, StringComparison.OrdinalIgnoreCase),
            });
        }
        return list;
    }

    public async Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT s.name,
                   SUM(CASE WHEN o.type = 'U' THEN 1 ELSE 0 END) AS table_count,
                   SUM(CASE WHEN o.type = 'V' THEN 1 ELSE 0 END) AS view_count
            FROM sys.schemas s
            LEFT JOIN sys.objects o ON o.schema_id = s.schema_id AND o.type IN ('U','V') AND o.is_ms_shipped = 0
            WHERE s.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest', 'db_owner', 'db_accessadmin', 'db_securityadmin', 'db_ddladmin', 'db_backupoperator', 'db_datareader', 'db_datawriter', 'db_denydatareader', 'db_denydatawriter')
            GROUP BY s.name, s.schema_id
            -- kullanıcının açtığı şemalar (5-16383) boşken de görünür
            HAVING COUNT(o.object_id) > 0 OR s.name = 'dbo' OR s.schema_id BETWEEN 5 AND 16383
            ORDER BY CASE WHEN s.name = 'dbo' THEN 0 ELSE 1 END, s.name;
            """;
        var list = new List<SchemaInfo>();
        await using var cmd = new SqlCommand(sql, conn);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            list.Add(new SchemaInfo
            {
                Name = r.GetString(0),
                TableCount = r.GetInt32(1),
                ViewCount = r.GetInt32(2),
            });
        }
        return list;
    }

    public async Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT
                CASE o.type
                    WHEN 'U' THEN 'table'
                    WHEN 'V' THEN 'view'
                    WHEN 'P' THEN 'procedure'
                    ELSE 'function'
                END AS kind,
                s.name AS schema_name,
                o.name AS obj_name,
                CASE WHEN o.type = 'U' THEN ps.row_count ELSE NULL END AS est_rows,
                CASE WHEN o.type = 'U' THEN ps.total_bytes ELSE NULL END AS size_bytes
            FROM sys.objects o
            JOIN sys.schemas s ON s.schema_id = o.schema_id
            LEFT JOIN (
                SELECT object_id,
                       SUM(CASE WHEN index_id IN (0,1) THEN row_count ELSE 0 END) AS row_count,
                       SUM(reserved_page_count) * 8192 AS total_bytes
                FROM sys.dm_db_partition_stats
                GROUP BY object_id
            ) ps ON ps.object_id = o.object_id
            WHERE s.name = @schema
              AND o.is_ms_shipped = 0
              AND o.type IN ('U','V','P','FN','IF','TF')
            ORDER BY kind, o.name;
            """;
        var list = new List<DbObjectInfo>();
        await using var cmd = new SqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("@schema", schema);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            list.Add(new DbObjectInfo
            {
                Kind = r.GetString(0),
                Schema = r.GetString(1),
                Name = r.GetString(2),
                EstimatedRows = r.IsDBNull(3) ? null : r.GetInt64(3),
                SizeBytes = r.IsDBNull(4) ? null : r.GetInt64(4),
            });
        }
        return list;
    }

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);

        var structure = new TableStructure { Schema = schema, Table = table };

        // Stats
        const string statsSql = """
            SELECT o.type,
                   SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.row_count ELSE 0 END),
                   SUM(ps.reserved_page_count) * 8192,
                   SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.used_page_count ELSE 0 END) * 8192,
                   SUM(CASE WHEN ps.index_id > 1 THEN ps.used_page_count ELSE 0 END) * 8192
            FROM sys.objects o
            JOIN sys.schemas s ON s.schema_id = o.schema_id
            LEFT JOIN sys.dm_db_partition_stats ps ON ps.object_id = o.object_id
            WHERE s.name = @schema AND o.name = @table
            GROUP BY o.type;
            """;
        await using (var cmd = new SqlCommand(statsSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            cmd.Parameters.AddWithValue("@table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (await r.ReadAsync(ct))
            {
                var t = r.GetString(0).Trim();
                structure.Kind = t == "V" ? "view" : "table";
                structure.RowCount = r.IsDBNull(1) ? null : r.GetInt64(1);
                structure.TotalSizeBytes = r.IsDBNull(2) ? null : r.GetInt64(2);
                structure.DataSizeBytes = r.IsDBNull(3) ? null : r.GetInt64(3);
                structure.IndexSizeBytes = r.IsDBNull(4) ? null : r.GetInt64(4);
            }
        }

        // Columns
        const string colsSql = """
            SELECT
                c.column_id,
                c.name,
                t.name AS raw_type,
                CASE
                    WHEN t.name IN ('varchar','char','varbinary','binary') THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'MAX' ELSE CAST(c.max_length AS varchar(10)) END + ')'
                    WHEN t.name IN ('nvarchar','nchar') THEN t.name + '(' + CASE WHEN c.max_length = -1 THEN 'MAX' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')'
                    WHEN t.name IN ('decimal','numeric') THEN t.name + '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')'
                    ELSE t.name
                END AS formatted_type,
                c.is_nullable,
                dc.definition,
                CASE WHEN EXISTS (
                    SELECT 1 FROM sys.indexes i
                    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                    WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id
                ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END AS is_pk,
                c.is_identity,
                CAST(c.max_length AS int),
                CAST(c.precision AS int),
                CAST(c.scale AS int),
                c.is_computed
            FROM sys.columns c
            JOIN sys.objects o ON o.object_id = c.object_id
            JOIN sys.schemas s ON s.schema_id = o.schema_id
            JOIN sys.types t ON t.user_type_id = c.user_type_id
            LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
            WHERE s.name = @schema AND o.name = @table
            ORDER BY c.column_id;
            """;
        await using (var cmd = new SqlCommand(colsSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            cmd.Parameters.AddWithValue("@table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                structure.Columns.Add(new ColumnInfo
                {
                    Ordinal = r.GetInt32(0),
                    Name = r.GetString(1),
                    RawType = r.GetString(2),
                    DataType = r.GetString(3),
                    IsNullable = r.GetBoolean(4),
                    DefaultValue = r.IsDBNull(5) ? null : r.GetString(5),
                    IsPrimaryKey = r.GetBoolean(6),
                    IsIdentity = r.GetBoolean(7),
                    MaxLength = r.IsDBNull(8) ? null : r.GetInt32(8),
                    Precision = r.IsDBNull(9) ? null : r.GetInt32(9),
                    Scale = r.IsDBNull(10) ? null : r.GetInt32(10),
                    IsComputed = r.GetBoolean(11),
                });
            }
        }

        // Foreign keys
        const string fkSql = """
            SELECT
                fk.name,
                s1.name, t1.name, c1.name,
                s2.name, t2.name, c2.name,
                fk.delete_referential_action_desc,
                fk.update_referential_action_desc
            FROM sys.foreign_keys fk
            JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
            JOIN sys.tables t1 ON t1.object_id = fkc.parent_object_id
            JOIN sys.schemas s1 ON s1.schema_id = t1.schema_id
            JOIN sys.columns c1 ON c1.object_id = t1.object_id AND c1.column_id = fkc.parent_column_id
            JOIN sys.tables t2 ON t2.object_id = fkc.referenced_object_id
            JOIN sys.schemas s2 ON s2.schema_id = t2.schema_id
            JOIN sys.columns c2 ON c2.object_id = t2.object_id AND c2.column_id = fkc.referenced_column_id
            WHERE s1.name = @schema AND t1.name = @table
            ORDER BY fk.name;
            """;
        await using (var cmd = new SqlCommand(fkSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            cmd.Parameters.AddWithValue("@table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var fk = new ForeignKeyInfo
                {
                    Name = r.GetString(0),
                    FromSchema = r.GetString(1),
                    FromTable = r.GetString(2),
                    FromColumn = r.GetString(3),
                    ToSchema = r.GetString(4),
                    ToTable = r.GetString(5),
                    ToColumn = r.GetString(6),
                    OnDelete = r.IsDBNull(7) ? null : r.GetString(7).Replace('_', ' '),
                    OnUpdate = r.IsDBNull(8) ? null : r.GetString(8).Replace('_', ' '),
                };
                structure.ForeignKeys.Add(fk);
                var col = structure.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
                if (col != null)
                {
                    col.IsForeignKey = true;
                    col.ForeignSchema = fk.ToSchema;
                    col.ForeignTable = fk.ToTable;
                    col.ForeignColumn = fk.ToColumn;
                }
            }
        }

        // Indexes
        const string idxSql = """
            SELECT i.name, i.is_unique, i.is_primary_key, i.type_desc, c.name
            FROM sys.indexes i
            JOIN sys.objects o ON o.object_id = i.object_id
            JOIN sys.schemas s ON s.schema_id = o.schema_id
            JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
            JOIN sys.columns c ON c.object_id = i.object_id AND c.column_id = ic.column_id
            WHERE s.name = @schema AND o.name = @table AND i.name IS NOT NULL
            ORDER BY i.is_primary_key DESC, i.name, ic.key_ordinal;
            """;
        var idxMap = new Dictionary<string, IndexInfo>(StringComparer.OrdinalIgnoreCase);
        await using (var cmd = new SqlCommand(idxSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            cmd.Parameters.AddWithValue("@table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var name = r.GetString(0);
                if (!idxMap.TryGetValue(name, out var info))
                {
                    info = new IndexInfo
                    {
                        Name = name,
                        IsUnique = r.GetBoolean(1),
                        IsPrimary = r.GetBoolean(2),
                        Type = r.GetString(3),
                    };
                    idxMap[name] = info;
                    structure.Indexes.Add(info);
                }
                info.Columns.Add(r.GetString(4));
            }
        }

        // Reconstruct T-SQL DDL
        if (structure.Kind == "view")
        {
            await using var cmd = new SqlCommand("SELECT OBJECT_DEFINITION(OBJECT_ID(@full))", conn);
            cmd.Parameters.AddWithValue("@full", $"{QuoteIdent(schema)}.{QuoteIdent(table)}");
            structure.Ddl = await cmd.ExecuteScalarAsync(ct) as string ?? "";
        }
        else
        {
            var sb = new StringBuilder();
            sb.AppendLine($"CREATE TABLE {QuoteIdent(schema)}.{QuoteIdent(table)} (");
            var lines = new List<string>();
            foreach (var c in structure.Columns)
            {
                var line = $"  {QuoteIdent(c.Name)} {c.DataType}";
                if (c.IsIdentity) line += " IDENTITY(1,1)";
                line += c.IsNullable ? " NULL" : " NOT NULL";
                if (!string.IsNullOrEmpty(c.DefaultValue)) line += $" DEFAULT {c.DefaultValue}";
                lines.Add(line);
            }
            var pks = structure.Columns.Where(c => c.IsPrimaryKey).Select(c => QuoteIdent(c.Name)).ToList();
            if (pks.Count > 0) lines.Add($"  PRIMARY KEY ({string.Join(", ", pks)})");
            foreach (var fk in structure.ForeignKeys)
            {
                lines.Add($"  CONSTRAINT {QuoteIdent(fk.Name)} FOREIGN KEY ({QuoteIdent(fk.FromColumn)}) REFERENCES {QuoteIdent(fk.ToSchema)}.{QuoteIdent(fk.ToTable)} ({QuoteIdent(fk.ToColumn)})");
            }
            sb.AppendLine(string.Join(",\n", lines));
            sb.AppendLine(");");
            structure.Ddl = sb.ToString();
        }

        return structure;
    }

    public async Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);

        var diagram = new SchemaDiagram { Schema = schema };
        var tableMap = new Dictionary<string, DiagramTable>(StringComparer.OrdinalIgnoreCase);

        const string colsSql = """
            SELECT
                t.name,
                c.column_id,
                c.name,
                ty.name,
                c.is_nullable,
                CASE WHEN EXISTS (
                    SELECT 1 FROM sys.indexes i
                    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                    WHERE i.object_id = c.object_id AND i.is_primary_key = 1 AND ic.column_id = c.column_id
                ) THEN CAST(1 AS bit) ELSE CAST(0 AS bit) END
            FROM sys.tables t
            JOIN sys.schemas s ON s.schema_id = t.schema_id
            JOIN sys.columns c ON c.object_id = t.object_id
            JOIN sys.types ty ON ty.user_type_id = c.user_type_id
            WHERE s.name = @schema AND t.is_ms_shipped = 0
            ORDER BY t.name, c.column_id;
            """;
        await using (var cmd = new SqlCommand(colsSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var tblName = r.GetString(0);
                if (!tableMap.TryGetValue(tblName, out var dt))
                {
                    dt = new DiagramTable { Schema = schema, Name = tblName };
                    tableMap[tblName] = dt;
                    diagram.Tables.Add(dt);
                }
                dt.Columns.Add(new ColumnInfo
                {
                    Ordinal = r.GetInt32(1),
                    Name = r.GetString(2),
                    DataType = r.GetString(3),
                    IsNullable = r.GetBoolean(4),
                    IsPrimaryKey = r.GetBoolean(5),
                });
            }
        }

        const string fkSql = """
            SELECT fk.name, s1.name, t1.name, c1.name, s2.name, t2.name, c2.name
            FROM sys.foreign_keys fk
            JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
            JOIN sys.tables t1 ON t1.object_id = fkc.parent_object_id
            JOIN sys.schemas s1 ON s1.schema_id = t1.schema_id
            JOIN sys.columns c1 ON c1.object_id = t1.object_id AND c1.column_id = fkc.parent_column_id
            JOIN sys.tables t2 ON t2.object_id = fkc.referenced_object_id
            JOIN sys.schemas s2 ON s2.schema_id = t2.schema_id
            JOIN sys.columns c2 ON c2.object_id = t2.object_id AND c2.column_id = fkc.referenced_column_id
            WHERE s1.name = @schema;
            """;
        await using (var cmd = new SqlCommand(fkSql, conn))
        {
            cmd.Parameters.AddWithValue("@schema", schema);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var fk = new ForeignKeyInfo
                {
                    Name = r.GetString(0),
                    FromSchema = r.GetString(1),
                    FromTable = r.GetString(2),
                    FromColumn = r.GetString(3),
                    ToSchema = r.GetString(4),
                    ToTable = r.GetString(5),
                    ToColumn = r.GetString(6),
                };
                diagram.Relations.Add(fk);
                if (tableMap.TryGetValue(fk.FromTable, out var dt))
                {
                    var col = dt.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
                    if (col != null) col.IsForeignKey = true;
                }
            }
        }

        return diagram;
    }

    public async Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = new SqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT s.name, o.name, CASE WHEN o.type = 'V' THEN 'view' ELSE 'table' END, c.name
            FROM sys.objects o
            JOIN sys.schemas s ON s.schema_id = o.schema_id
            JOIN sys.columns c ON c.object_id = o.object_id
            WHERE o.type IN ('U','V') AND o.is_ms_shipped = 0
            ORDER BY s.name, o.name, c.column_id;
            """;
        var map = new Dictionary<string, CompletionItem>(StringComparer.OrdinalIgnoreCase);
        await using var cmd = new SqlCommand(sql, conn);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var s = r.GetString(0);
            var t = r.GetString(1);
            var key = $"{s}.{t}";
            if (!map.TryGetValue(key, out var item))
            {
                item = new CompletionItem { Schema = s, Table = t, Kind = r.GetString(2) };
                map[key] = item;
            }
            item.Columns.Add(r.GetString(3));
        }
        return map.Values.ToList();
    }

    public async Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var result = new QueryResult
        {
            RequestId = requestId,
            StatementType = ReaderHelper.DetectStatementType(sql),
        };

        try
        {
            await using var lease = await QuerySessions.LeaseAsync(async () =>
            {
                var opened = new SqlConnection(BuildConnectionString(profile, database));
                await opened.OpenAsync(ct);
                return opened;
            }, ct);
            var conn = (SqlConnection)lease.Connection;
            SqlInfoMessageEventHandler info = (_, e) =>
            {
                if (!string.IsNullOrEmpty(e.Message))
                    result.Messages.Add(e.Message);
            };
            conn.InfoMessage += info;
            lease.OnRelease(() => conn.InfoMessage -= info);
            if (lease.Renewed) result.Messages.Add(Msg.T("Bağlantı yenilendi: açık işlem ve geçici tablolar kayboldu.", "Connection renewed: the open transaction and temporary tables were lost."));

            await using var cmd = new SqlCommand(sql, conn) { CommandTimeout = 0 };
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });

            await using var reader = await cmd.ExecuteReaderAsync(ct);
            if (reader.FieldCount > 0)
            {
                var (cols, rows, truncated) = ReaderHelper.ReadResultSet(reader, maxRows, ct);
                result.Columns = cols;
                result.Rows = rows;
                result.RowCount = rows.Count;
                result.Truncated = truncated;
            }
            // Sonraki komutların hataları ancak sonuçlar sonuna kadar okununca gelir
            while (await reader.NextResultAsync(ct)) { }
            result.AffectedRows = reader.RecordsAffected;
            sw.Stop();
            result.ElapsedMs = sw.ElapsedMilliseconds;
            result.Messages.Add(result.Columns.Count > 0
                ? Msg.Rows(result.RowCount, result.ElapsedMs, result.Truncated)
                : Msg.Done(result.ElapsedMs, result.AffectedRows));
            return result;
        }
        catch (OperationCanceledException)
        {
            sw.Stop();
            return new QueryResult
            {
                RequestId = requestId,
                Ok = false,
                Cancelled = true,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = Msg.T("Sorgu kullanıcı tarafından iptal edildi.", "The query was cancelled by the user."),
            };
        }
        catch (SqlException sqlEx)
        {
            sw.Stop();
            if (ct.IsCancellationRequested)
            {
                return new QueryResult
                {
                    RequestId = requestId,
                    Ok = false,
                    Cancelled = true,
                    ElapsedMs = sw.ElapsedMilliseconds,
                    Error = Msg.T("Sorgu iptal edildi.", "Query cancelled."),
                };
            }
            return new QueryResult
            {
                RequestId = requestId,
                Ok = false,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = sqlEx.Message,
                ErrorLine = sqlEx.LineNumber > 0 ? sqlEx.LineNumber : null,
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new QueryResult
            {
                RequestId = requestId,
                Ok = false,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = ex.Message,
            };
        }
    }

    // Tahmini yürütme planı. SHOWPLAN açıkken sunucu gelen komutları çalıştırmaz, yalnızca planlar.
    public async Task<QueryResult> ExplainAsync(ConnectionProfile profile, string database, string sql, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        string[] wanted = ["StmtText", "PhysicalOp", "LogicalOp", "EstimateRows", "EstimateIO", "EstimateCPU", "TotalSubtreeCost", "Warnings"];
        try
        {
            // Havuzsuz ayrı bağlantı: SHOWPLAN ayarı başka sorgulara bulaşamaz
            var builder = new SqlConnectionStringBuilder(BuildConnectionString(profile, database)) { Pooling = false };
            await using var conn = new SqlConnection(builder.ConnectionString);
            await conn.OpenAsync(ct);
            await using (var on = new SqlCommand("SET SHOWPLAN_ALL ON", conn))
                await on.ExecuteNonQueryAsync(ct);

            var rows = new List<object?[]>();
            await using var cmd = new SqlCommand(sql, conn) { CommandTimeout = 0 };
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            do
            {
                if (reader.FieldCount == 0) continue;
                var at = wanted.Select(reader.GetOrdinal).ToArray();
                while (await reader.ReadAsync(ct))
                {
                    var row = at.Select(i => reader.IsDBNull(i) ? null : reader.GetValue(i)).ToArray();
                    // Ağaç girintisi tabloda kaybolmasın
                    if (row[0] is string text)
                    {
                        var indent = text.Length - text.TrimStart(' ').Length;
                        row[0] = new string('\u00a0', indent) + text[indent..];
                    }
                    rows.Add(row);
                }
            } while (await reader.NextResultAsync(ct));

            sw.Stop();
            return new QueryResult
            {
                RequestId = requestId,
                Ok = true,
                Columns = wanted.Select((name, i) => new ResultColumn
                {
                    Name = i == 0 ? "Plan" : name,
                    DataType = i is >= 3 and <= 6 ? "float" : "nvarchar",
                    IsNumeric = i is >= 3 and <= 6,
                }).ToList(),
                Rows = rows,
                RowCount = rows.Count,
                ElapsedMs = sw.ElapsedMilliseconds,
                Messages = [Msg.T($"Tahmini plan alındı ({Msg.Seconds(sw.ElapsedMilliseconds)}). Sorgu çalıştırılmadı.", $"Estimated plan retrieved ({Msg.Seconds(sw.ElapsedMilliseconds)}). The query was not run.")],
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new QueryResult
            {
                RequestId = requestId,
                Ok = false,
                Cancelled = ct.IsCancellationRequested,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = ct.IsCancellationRequested ? Msg.T("Sorgu iptal edildi.", "Query cancelled.") : ex.Message,
            };
        }
    }

    public async Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var reqId = request.RequestId ?? Guid.NewGuid().ToString("N");
        var page = Math.Max(1, request.Page);
        var pageSize = Math.Clamp(request.PageSize, 10, 10000);
        var offset = (page - 1) * pageSize;
        var fullName = $"{QuoteIdent(request.Schema)}.{QuoteIdent(request.Table)}";
        var whereSql = string.IsNullOrWhiteSpace(request.Filter) ? "" : $" WHERE {request.Filter}";
        var sortTerms = (request.Sorts != null && request.Sorts.Count > 0)
            ? request.Sorts
                .Where(s => !string.IsNullOrWhiteSpace(s.Column))
                .Select(s => $"{QuoteIdent(s.Column)} {(string.Equals(s.Dir, "DESC", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC")}")
                .ToList()
            : (!string.IsNullOrWhiteSpace(request.OrderBy)
                ? [$"{QuoteIdent(request.OrderBy)} {(string.Equals(request.OrderDir, "DESC", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC")}"]
                : []);
        var orderSql = sortTerms.Count > 0
            ? $" ORDER BY {string.Join(", ", sortTerms)}"
            : " ORDER BY (SELECT NULL)";

        try
        {
            await using var conn = new SqlConnection(BuildConnectionString(profile, request.Database));
            await conn.OpenAsync(ct);

            // mekânsal ve hierarchyid türleri istemcide okunamaz: metin olarak istenir
            var types = await RowMatch.ColumnsAsync(conn, fullName, ct);
            static bool Spatial(string type) => type.EndsWith("geography") || type.EndsWith("geometry") || type.EndsWith("hierarchyid");
            var select = types.Values.Any(t => Spatial(t.Name))
                ? string.Join(", ", types.Select(t => Spatial(t.Value.Name) ? $"{QuoteIdent(t.Key)}.ToString() AS {QuoteIdent(t.Key)}" : QuoteIdent(t.Key)))
                : "*";
            var dataSql = $"SELECT {select} FROM {fullName}{whereSql}{orderSql} OFFSET {offset} ROWS FETCH NEXT {pageSize} ROWS ONLY";
            await using var cmd = new SqlCommand(dataSql, conn) { CommandTimeout = 0 };
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });

            List<ResultColumn> cols;
            List<object?[]> rows;
            bool truncated;
            await using (var reader = await cmd.ExecuteReaderAsync(ct))
            {
                (cols, rows, truncated) = ReaderHelper.ReadResultSet(reader, pageSize, ct);
            }

            long? totalCount = null;
            try
            {
                await using var cntCmd = new SqlCommand($"SELECT COUNT_BIG(*) FROM {fullName}{whereSql}", conn) { CommandTimeout = 10 };
                var cntObj = await cntCmd.ExecuteScalarAsync(ct);
                if (cntObj is long l) totalCount = l;
            }
            catch { }

            sw.Stop();
            return new QueryResult
            {
                RequestId = reqId,
                Ok = true,
                Columns = cols,
                Rows = rows,
                RowCount = rows.Count,
                TotalCount = totalCount,
                ElapsedMs = sw.ElapsedMilliseconds,
                Truncated = truncated,
                StatementType = "SELECT",
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new QueryResult
            {
                RequestId = reqId,
                Ok = false,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = ex.Message,
            };
        }
    }

    public async Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var fullName = $"{QuoteIdent(request.Schema)}.{QuoteIdent(request.Table)}";
        var preview = new StringBuilder();

        foreach (var ins in request.Inserts)
        {
            if (ins.Count == 0)
            {
                preview.AppendLine($"INSERT INTO {fullName} DEFAULT VALUES;");
            }
            else
            {
                var cols = string.Join(", ", ins.Keys.Select(QuoteIdent));
                var vals = string.Join(", ", ins.Values.Select(ReaderHelper.FormatSqlLiteral));
                preview.AppendLine($"INSERT INTO {fullName} ({cols}) VALUES ({vals});");
            }
        }
        foreach (var upd in request.Updates)
        {
            var sets = string.Join(", ", upd.Values.Select(kv => $"{QuoteIdent(kv.Key)} = {ReaderHelper.FormatSqlLiteral(kv.Value)}"));
            var wheres = string.Join(" AND ", upd.Keys.Select(kv =>
                ReaderHelper.UnwrapJsonValue(kv.Value) is DBNull
                    ? $"{QuoteIdent(kv.Key)} IS NULL"
                    : $"{QuoteIdent(kv.Key)} = {ReaderHelper.FormatSqlLiteral(kv.Value)}"));
            preview.AppendLine($"UPDATE {fullName} SET {sets} WHERE {wheres};");
        }
        foreach (var del in request.Deletes)
        {
            var wheres = string.Join(" AND ", del.Select(kv =>
                ReaderHelper.UnwrapJsonValue(kv.Value) is DBNull
                    ? $"{QuoteIdent(kv.Key)} IS NULL"
                    : $"{QuoteIdent(kv.Key)} = {ReaderHelper.FormatSqlLiteral(kv.Value)}"));
            preview.AppendLine($"DELETE FROM {fullName} WHERE {wheres};");
        }

        if (previewOnly)
        {
            return new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };
        }

        try
        {
            await using var conn = new SqlConnection(BuildConnectionString(profile, request.Database));
            await conn.OpenAsync(ct);
            await using var tx = (SqlTransaction)await conn.BeginTransactionAsync(ct);
            int inserted = 0, updated = 0, deleted = 0;
            var columns = await RowMatch.ColumnsAsync(conn, fullName, ct, tx);
            object Bind(string name, object? value) => RowMatch.Bind(value, columns.GetValueOrDefault(name, (typeof(object), "")));
            // '=' ile karşılaştırılamayan türler metne ya da bayta çevrilir
            string Column(string name) => columns.GetValueOrDefault(name).Name switch
            {
                "text" or "ntext" or "xml" => $"CAST({QuoteIdent(name)} AS nvarchar(max))",
                "image" => $"CAST({QuoteIdent(name)} AS varbinary(max))",
                var t when t != null && (t.EndsWith("geography") || t.EndsWith("geometry") || t.EndsWith("hierarchyid")) => $"{QuoteIdent(name)}.ToString()",
                _ => QuoteIdent(name),
            };
            // trigger'ların yazdıkları sayılmasın diye @@ROWCOUNT okunur
            async Task<int> Run(SqlCommand command)
            {
                var count = command.Parameters.Add("@rc", System.Data.SqlDbType.Int);
                count.Direction = System.Data.ParameterDirection.Output;
                command.CommandText += "; SET @rc = @@ROWCOUNT";
                await command.ExecuteNonQueryAsync(ct);
                var affected = count.Value is int n ? n : 0;
                RowMatch.RequireRow(affected);
                return affected;
            }

            foreach (var ins in request.Inserts)
            {
                await using var cmd = new SqlCommand { Connection = conn, Transaction = tx };
                if (ins.Count == 0)
                {
                    cmd.CommandText = $"INSERT INTO {fullName} DEFAULT VALUES";
                }
                else
                {
                    var pNames = new List<string>();
                    var colNames = new List<string>();
                    var i = 0;
                    foreach (var kv in ins)
                    {
                        var pn = $"@p{i++}";
                        colNames.Add(QuoteIdent(kv.Key));
                        pNames.Add(pn);
                        cmd.Parameters.AddWithValue(pn, Bind(kv.Key, kv.Value));
                    }
                    cmd.CommandText = $"INSERT INTO {fullName} ({string.Join(", ", colNames)}) VALUES ({string.Join(", ", pNames)})";
                }
                inserted += await cmd.ExecuteNonQueryAsync(ct);
            }

            foreach (var upd in request.Updates)
            {
                if (upd.Values.Count == 0) continue;
                await using var cmd = new SqlCommand { Connection = conn, Transaction = tx };
                var i = 0;
                var setParts = new List<string>();
                foreach (var kv in upd.Values)
                {
                    var pn = $"@s{i++}";
                    setParts.Add($"{QuoteIdent(kv.Key)} = {pn}");
                    cmd.Parameters.AddWithValue(pn, Bind(kv.Key, kv.Value));
                }
                var whereParts = new List<string>();
                foreach (var kv in upd.Keys)
                {
                    var val = ReaderHelper.UnwrapJsonValue(kv.Value);
                    if (val == null || val is DBNull)
                    {
                        whereParts.Add($"{QuoteIdent(kv.Key)} IS NULL");
                    }
                    else
                    {
                        var pn = $"@w{i++}";
                        whereParts.Add($"{Column(kv.Key)} = {pn}");
                        cmd.Parameters.AddWithValue(pn, Bind(kv.Key, kv.Value));
                    }
                }
                cmd.CommandText = $"UPDATE TOP (1) {fullName} SET {string.Join(", ", setParts)} WHERE {string.Join(" AND ", whereParts)}";
                updated += await Run(cmd);
            }

            foreach (var del in request.Deletes)
            {
                await using var cmd = new SqlCommand { Connection = conn, Transaction = tx };
                var i = 0;
                var whereParts = new List<string>();
                foreach (var kv in del)
                {
                    var val = ReaderHelper.UnwrapJsonValue(kv.Value);
                    if (val == null || val is DBNull)
                    {
                        whereParts.Add($"{QuoteIdent(kv.Key)} IS NULL");
                    }
                    else
                    {
                        var pn = $"@d{i++}";
                        whereParts.Add($"{Column(kv.Key)} = {pn}");
                        cmd.Parameters.AddWithValue(pn, Bind(kv.Key, kv.Value));
                    }
                }
                cmd.CommandText = $"DELETE TOP (1) FROM {fullName} WHERE {string.Join(" AND ", whereParts)}";
                deleted += await Run(cmd);
            }

            await tx.CommitAsync(ct);
            sw.Stop();
            return new DataChangesResult
            {
                Ok = true,
                Inserted = inserted,
                Updated = updated,
                Deleted = deleted,
                ElapsedMs = sw.ElapsedMilliseconds,
                PreviewSql = preview.ToString(),
            };
        }
        catch (Exception ex)
        {
            sw.Stop();
            return new DataChangesResult
            {
                Ok = false,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = ex.Message,
                PreviewSql = preview.ToString(),
            };
        }
    }
}
