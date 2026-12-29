using System.Diagnostics;
using System.Text;
using Npgsql;
using dbZ.Models;

namespace dbZ.Database;

public sealed class PostgresProvider : IDatabaseProvider
{
    internal static string BuildConnectionString(ConnectionProfile p, string? databaseOverride = null)
    {
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = p.Host,
            Port = p.Port > 0 ? p.Port : 5432,
            Database = !string.IsNullOrWhiteSpace(databaseOverride) ? databaseOverride : (string.IsNullOrWhiteSpace(p.Database) ? "postgres" : p.Database),
            Username = p.Username,
            Password = p.Password ?? "",
            Pooling = true,
            MinPoolSize = 0,
            MaxPoolSize = 10,
            Timeout = 10,
            CommandTimeout = 0,
            ApplicationName = "dbZ",
            SslMode = Enum.TryParse<SslMode>(p.SslMode, true, out var ssl) ? ssl : SslMode.Prefer,
        };
        return builder.ConnectionString;
    }

    private static string QuoteIdent(string ident) => $"\"{ident.Replace("\"", "\"\"")}\"";

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await using var conn = new NpgsqlConnection(BuildConnectionString(profile));
            await conn.OpenAsync(ct);
            await using var cmd = new NpgsqlCommand("SELECT version(), current_database(), current_user", conn);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            string? ver = null, db = null, user = null;
            if (await r.ReadAsync(ct))
            {
                ver = r.GetString(0).Split(" on ")[0];
                db = r.GetString(1);
                user = r.GetString(2);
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
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT d.datname,
                   CASE WHEN has_database_privilege(current_user, d.datname, 'CONNECT')
                        THEN pg_database_size(d.datname) ELSE NULL END AS size_bytes
            FROM pg_database d
            WHERE d.datistemplate = false
            ORDER BY d.datname;
            """;
        var list = new List<DatabaseInfo>();
        await using var cmd = new NpgsqlCommand(sql, conn);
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
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT n.nspname,
                   COUNT(*) FILTER (WHERE c.relkind IN ('r','p','f')) AS table_count,
                   COUNT(*) FILTER (WHERE c.relkind IN ('v','m')) AS view_count
            FROM pg_namespace n
            LEFT JOIN pg_class c ON c.relnamespace = n.oid
            WHERE n.nspname NOT LIKE 'pg_toast%'
              AND n.nspname NOT LIKE 'pg_temp_%'
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            GROUP BY n.nspname
            ORDER BY CASE WHEN n.nspname = 'public' THEN 0 ELSE 1 END, n.nspname;
            """;
        var list = new List<SchemaInfo>();
        await using var cmd = new NpgsqlCommand(sql, conn);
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
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT
                CASE c.relkind
                    WHEN 'v' THEN 'view'
                    WHEN 'm' THEN 'matview'
                    ELSE 'table'
                END AS kind,
                n.nspname,
                c.relname,
                CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint ELSE NULL END AS est_rows,
                CASE WHEN c.relkind IN ('r','p','m') THEN pg_total_relation_size(c.oid) ELSE NULL END AS size_bytes,
                obj_description(c.oid, 'pg_class') AS comment
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = @schema
              AND c.relkind IN ('r','p','f','v','m')
            UNION ALL
            SELECT
                CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS kind,
                n.nspname,
                p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
                NULL::bigint,
                NULL::bigint,
                obj_description(p.oid, 'pg_proc')
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = @schema
              AND p.prokind IN ('f','p')
            ORDER BY 1, 3;
            """;
        var list = new List<DbObjectInfo>();
        await using var cmd = new NpgsqlCommand(sql, conn);
        cmd.Parameters.AddWithValue("schema", schema);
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
                Comment = r.IsDBNull(5) ? null : r.GetString(5),
            });
        }
        return list;
    }

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);

        var structure = new TableStructure { Schema = schema, Table = table };

        // Stats
        const string statsSql = """
            SELECT c.relkind::text,
                   CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint ELSE NULL END,
                   CASE WHEN c.relkind IN ('r','p','m') THEN pg_total_relation_size(c.oid) ELSE NULL END,
                   CASE WHEN c.relkind IN ('r','p','m') THEN pg_relation_size(c.oid) ELSE NULL END,
                   CASE WHEN c.relkind IN ('r','p','m') THEN pg_indexes_size(c.oid) ELSE NULL END
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = @schema AND c.relname = @table;
            """;
        await using (var cmd = new NpgsqlCommand(statsSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
            cmd.Parameters.AddWithValue("table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            if (await r.ReadAsync(ct))
            {
                var relkind = r.GetString(0);
                structure.Kind = relkind switch { "v" => "view", "m" => "matview", _ => "table" };
                structure.RowCount = r.IsDBNull(1) ? null : r.GetInt64(1);
                structure.TotalSizeBytes = r.IsDBNull(2) ? null : r.GetInt64(2);
                structure.DataSizeBytes = r.IsDBNull(3) ? null : r.GetInt64(3);
                structure.IndexSizeBytes = r.IsDBNull(4) ? null : r.GetInt64(4);
            }
        }

        // Columns
        const string colsSql = """
            SELECT
                a.attnum AS ordinal,
                a.attname AS name,
                pg_catalog.format_type(a.atttypid, a.atttypmod) AS formatted_type,
                t.typname AS raw_type,
                NOT a.attnotnull AS is_nullable,
                pg_get_expr(ad.adbin, ad.adrelid) AS default_val,
                EXISTS (
                    SELECT 1 FROM pg_constraint con
                    WHERE con.conrelid = a.attrelid AND con.contype = 'p' AND a.attnum = ANY(con.conkey)
                ) AS is_pk,
                (a.attidentity <> '' OR COALESCE(pg_get_expr(ad.adbin, ad.adrelid), '') LIKE 'nextval(%') AS is_identity,
                col_description(a.attrelid, a.attnum) AS comment,
                to_jsonb(a) ->> 'attgenerated' = 's' AS is_computed
            FROM pg_attribute a
            JOIN pg_class c ON c.oid = a.attrelid
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_type t ON t.oid = a.atttypid
            LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
            WHERE n.nspname = @schema AND c.relname = @table
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY a.attnum;
            """;
        await using (var cmd = new NpgsqlCommand(colsSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
            cmd.Parameters.AddWithValue("table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                structure.Columns.Add(new ColumnInfo
                {
                    Ordinal = r.GetInt32(0),
                    Name = r.GetString(1),
                    DataType = r.GetString(2),
                    RawType = r.GetString(3),
                    IsNullable = r.GetBoolean(4),
                    DefaultValue = r.IsDBNull(5) ? null : r.GetString(5),
                    IsPrimaryKey = r.GetBoolean(6),
                    IsIdentity = r.GetBoolean(7),
                    Comment = r.IsDBNull(8) ? null : r.GetString(8),
                    IsComputed = !r.IsDBNull(9) && r.GetBoolean(9),
                });
            }
        }

        // Foreign keys
        const string fkSql = """
            SELECT
                con.conname,
                ns1.nspname AS from_schema,
                cl1.relname AS from_table,
                a1.attname AS from_col,
                ns2.nspname AS to_schema,
                cl2.relname AS to_table,
                a2.attname AS to_col,
                CASE con.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END,
                CASE con.confupdtype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END
            FROM pg_constraint con
            JOIN pg_class cl1 ON cl1.oid = con.conrelid
            JOIN pg_namespace ns1 ON ns1.oid = cl1.relnamespace
            JOIN pg_class cl2 ON cl2.oid = con.confrelid
            JOIN pg_namespace ns2 ON ns2.oid = cl2.relnamespace
            JOIN LATERAL unnest(con.conkey, con.confkey) AS cols(src, dst) ON true
            JOIN pg_attribute a1 ON a1.attrelid = con.conrelid AND a1.attnum = cols.src
            JOIN pg_attribute a2 ON a2.attrelid = con.confrelid AND a2.attnum = cols.dst
            WHERE con.contype = 'f' AND ns1.nspname = @schema AND cl1.relname = @table
            ORDER BY con.conname;
            """;
        await using (var cmd = new NpgsqlCommand(fkSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
            cmd.Parameters.AddWithValue("table", table);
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
                    OnDelete = r.IsDBNull(7) ? null : r.GetString(7),
                    OnUpdate = r.IsDBNull(8) ? null : r.GetString(8),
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
            SELECT
                ic.relname AS index_name,
                ix.indisunique,
                ix.indisprimary,
                am.amname AS index_type,
                ARRAY(
                    SELECT a.attname
                    FROM unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord)
                    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = k.attnum
                    ORDER BY k.ord
                ) AS cols,
                pg_get_indexdef(ix.indexrelid) AS def
            FROM pg_index ix
            JOIN pg_class tc ON tc.oid = ix.indrelid
            JOIN pg_namespace tn ON tn.oid = tc.relnamespace
            JOIN pg_class ic ON ic.oid = ix.indexrelid
            JOIN pg_am am ON am.oid = ic.relam
            WHERE tn.nspname = @schema AND tc.relname = @table
            ORDER BY ix.indisprimary DESC, ic.relname;
            """;
        await using (var cmd = new NpgsqlCommand(idxSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
            cmd.Parameters.AddWithValue("table", table);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                structure.Indexes.Add(new IndexInfo
                {
                    Name = r.GetString(0),
                    IsUnique = r.GetBoolean(1),
                    IsPrimary = r.GetBoolean(2),
                    Type = r.GetString(3).ToUpperInvariant(),
                    Columns = r.IsDBNull(4) ? [] : ((string[])r.GetValue(4)).ToList(),
                    Definition = r.IsDBNull(5) ? null : r.GetString(5),
                });
            }
        }

        // Reconstruct clean DDL
        if (structure.Kind is "view" or "matview")
        {
            await using var cmd = new NpgsqlCommand("SELECT pg_get_viewdef(c.oid, true) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = @schema AND c.relname = @table", conn);
            cmd.Parameters.AddWithValue("schema", schema);
            cmd.Parameters.AddWithValue("table", table);
            var def = await cmd.ExecuteScalarAsync(ct) as string ?? "";
            var kindKeyword = structure.Kind == "matview" ? "MATERIALIZED VIEW" : "VIEW";
            structure.Ddl = $"CREATE {kindKeyword} {QuoteIdent(schema)}.{QuoteIdent(table)} AS\n{def};";
        }
        else
        {
            var sb = new StringBuilder();
            sb.AppendLine($"CREATE TABLE {QuoteIdent(schema)}.{QuoteIdent(table)} (");
            var lines = new List<string>();
            foreach (var c in structure.Columns)
            {
                var line = $"  {QuoteIdent(c.Name)} {c.DataType}";
                if (!c.IsNullable) line += " NOT NULL";
                if (!string.IsNullOrEmpty(c.DefaultValue)) line += $" DEFAULT {c.DefaultValue}";
                lines.Add(line);
            }
            var pks = structure.Columns.Where(c => c.IsPrimaryKey).Select(c => QuoteIdent(c.Name)).ToList();
            if (pks.Count > 0) lines.Add($"  PRIMARY KEY ({string.Join(", ", pks)})");
            foreach (var fk in structure.ForeignKeys)
            {
                lines.Add($"  CONSTRAINT {QuoteIdent(fk.Name)} FOREIGN KEY ({QuoteIdent(fk.FromColumn)}) REFERENCES {QuoteIdent(fk.ToSchema)}.{QuoteIdent(fk.ToTable)} ({QuoteIdent(fk.ToColumn)})" +
                          (fk.OnDelete != null && fk.OnDelete != "NO ACTION" ? $" ON DELETE {fk.OnDelete}" : ""));
            }
            sb.AppendLine(string.Join(",\n", lines));
            sb.AppendLine(");");
            foreach (var idx in structure.Indexes.Where(i => !i.IsPrimary && !string.IsNullOrEmpty(i.Definition)))
            {
                sb.AppendLine();
                sb.Append(idx.Definition).AppendLine(";");
            }
            structure.Ddl = sb.ToString();
        }

        return structure;
    }

    public async Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);

        var diagram = new SchemaDiagram { Schema = schema };
        var tableMap = new Dictionary<string, DiagramTable>(StringComparer.OrdinalIgnoreCase);

        const string colsSql = """
            SELECT
                c.relname,
                CASE WHEN c.reltuples >= 0 THEN c.reltuples::bigint ELSE NULL END,
                a.attnum,
                a.attname,
                pg_catalog.format_type(a.atttypid, a.atttypmod),
                NOT a.attnotnull,
                EXISTS (
                    SELECT 1 FROM pg_constraint con
                    WHERE con.conrelid = a.attrelid AND con.contype = 'p' AND a.attnum = ANY(con.conkey)
                )
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE n.nspname = @schema
              AND c.relkind IN ('r','p')
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY c.relname, a.attnum;
            """;
        await using (var cmd = new NpgsqlCommand(colsSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var tblName = r.GetString(0);
                if (!tableMap.TryGetValue(tblName, out var dt))
                {
                    dt = new DiagramTable
                    {
                        Schema = schema,
                        Name = tblName,
                        EstimatedRows = r.IsDBNull(1) ? null : r.GetInt64(1),
                    };
                    tableMap[tblName] = dt;
                    diagram.Tables.Add(dt);
                }
                dt.Columns.Add(new ColumnInfo
                {
                    Ordinal = r.GetInt32(2),
                    Name = r.GetString(3),
                    DataType = r.GetString(4),
                    IsNullable = r.GetBoolean(5),
                    IsPrimaryKey = r.GetBoolean(6),
                });
            }
        }

        const string fkSql = """
            SELECT con.conname, ns1.nspname, cl1.relname, a1.attname, ns2.nspname, cl2.relname, a2.attname
            FROM pg_constraint con
            JOIN pg_class cl1 ON cl1.oid = con.conrelid
            JOIN pg_namespace ns1 ON ns1.oid = cl1.relnamespace
            JOIN pg_class cl2 ON cl2.oid = con.confrelid
            JOIN pg_namespace ns2 ON ns2.oid = cl2.relnamespace
            JOIN LATERAL unnest(con.conkey, con.confkey) AS cols(src, dst) ON true
            JOIN pg_attribute a1 ON a1.attrelid = con.conrelid AND a1.attnum = cols.src
            JOIN pg_attribute a2 ON a2.attrelid = con.confrelid AND a2.attnum = cols.dst
            WHERE con.contype = 'f' AND ns1.nspname = @schema;
            """;
        await using (var cmd = new NpgsqlCommand(fkSql, conn))
        {
            cmd.Parameters.AddWithValue("schema", schema);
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
        await using var conn = new NpgsqlConnection(BuildConnectionString(profile, database));
        await conn.OpenAsync(ct);
        const string sql = """
            SELECT n.nspname, c.relname,
                   CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview' ELSE 'table' END,
                   a.attname
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE n.nspname NOT LIKE 'pg_toast%'
              AND n.nspname NOT LIKE 'pg_temp_%'
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND c.relkind IN ('r','p','v','m','f')
              AND a.attnum > 0 AND NOT a.attisdropped
            ORDER BY n.nspname, c.relname, a.attnum;
            """;
        var map = new Dictionary<string, CompletionItem>(StringComparer.OrdinalIgnoreCase);
        await using var cmd = new NpgsqlCommand(sql, conn);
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
                var opened = new NpgsqlConnection(BuildConnectionString(profile, database));
                await opened.OpenAsync(ct);
                return opened;
            }, ct);
            var conn = (NpgsqlConnection)lease.Connection;
            NoticeEventHandler notice = (_, e) =>
            {
                if (!string.IsNullOrEmpty(e.Notice.MessageText))
                    result.Messages.Add($"{e.Notice.Severity}: {e.Notice.MessageText}");
            };
            conn.Notice += notice;
            lease.OnRelease(() => conn.Notice -= notice);
            if (lease.Renewed) result.Messages.Add(Msg.T("Bağlantı yenilendi: açık işlem ve geçici tablolar kayboldu.", "Connection renewed: the open transaction and temporary tables were lost."));

            await using var cmd = new NpgsqlCommand(sql, conn) { CommandTimeout = 0 };
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });

            await ReadExoticAsTextAsync(cmd, ct);
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            if (reader.FieldCount > 0)
            {
                var (cols, rows, truncated) = ReaderHelper.ReadResultSet(reader, maxRows, ct);
                result.Columns = cols;
                result.Rows = rows;
                result.RowCount = rows.Count;
                result.Truncated = truncated;
            }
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
        catch (PostgresException pgEx)
        {
            sw.Stop();
            if (ct.IsCancellationRequested || pgEx.SqlState == "57014")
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
                Error = pgEx.MessageText + (string.IsNullOrEmpty(pgEx.Detail) ? "" : $"\nDetay: {pgEx.Detail}") +
                        (string.IsNullOrEmpty(pgEx.Hint) ? "" : Msg.T($"\nİpucu: {pgEx.Hint}", $"\nHint: {pgEx.Hint}")),
                ErrorPosition = pgEx.Position > 0 ? pgEx.Position : null,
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
        var orderSql = sortTerms.Count > 0 ? $" ORDER BY {string.Join(", ", sortTerms)}" : "";

        try
        {
            await using var conn = new NpgsqlConnection(BuildConnectionString(profile, request.Database));
            await conn.OpenAsync(ct);

            var dataSql = $"SELECT * FROM {fullName}{whereSql}{orderSql} LIMIT {pageSize} OFFSET {offset}";
            await using var cmd = new NpgsqlCommand(dataSql, conn) { CommandTimeout = 0 };
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });

            List<ResultColumn> cols;
            List<object?[]> rows;
            bool truncated;
            await ReadExoticAsTextAsync(cmd, ct);
            await using (var reader = await cmd.ExecuteReaderAsync(ct))
            {
                (cols, rows, truncated) = ReaderHelper.ReadResultSet(reader, pageSize, ct);
            }

            long? totalCount = null;
            try
            {
                await using var cntCmd = new NpgsqlCommand($"SELECT COUNT(*)::bigint FROM {fullName}{whereSql}", conn) { CommandTimeout = 10 };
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

    // Npgsql'in okuyamadığı (enum, ay içeren interval, büyük numeric) ya da sınıf adı gösterdiği (dizi)
    // sütunlar sunucudan metin olarak istenir. SchemaOnly sorguyu çalıştırmaz; yalnızca tek deyimde denenir.
    private static async Task ReadExoticAsTextAsync(NpgsqlCommand cmd, CancellationToken ct)
    {
        if (cmd.CommandText.TrimEnd().TrimEnd(';').Contains(';')) return;
        bool[] text;
        await using (var schema = await cmd.ExecuteReaderAsync(System.Data.CommandBehavior.SchemaOnly, ct))
        {
            text = new bool[schema.FieldCount];
            for (var i = 0; i < text.Length; i++)
            {
                try
                {
                    var type = schema.GetDataTypeName(i);
                    text[i] = type.StartsWith("-") || schema.GetFieldType(i) == typeof(object) || type.EndsWith("[]") || type.StartsWith("numeric") || type.StartsWith("interval")
                        || type.StartsWith("bit") || schema.GetPostgresType(i) is Npgsql.PostgresTypes.PostgresCompositeType
                        or Npgsql.PostgresTypes.PostgresMultirangeType or Npgsql.PostgresTypes.PostgresEnumType;
                }
                catch { text[i] = true; }  // türü bilinmeyen sütun
            }
        }
        if (text.Contains(true)) cmd.UnknownResultTypeList = text;
    }

    // Metin değerin türünü sunucu sütundan çıkarsın: date, timestamp, uuid, json, enum sütunları "text" kabul etmez
    private static void AddValue(NpgsqlCommand cmd, string name, object value)
    {
        if (value is string text) cmd.Parameters.Add(new NpgsqlParameter(name, NpgsqlTypes.NpgsqlDbType.Unknown) { Value = text });
        else cmd.Parameters.AddWithValue(name, value);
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
            await using var conn = new NpgsqlConnection(BuildConnectionString(profile, request.Database));
            await conn.OpenAsync(ct);
            await using var tx = await conn.BeginTransactionAsync(ct);
            int inserted = 0, updated = 0, deleted = 0;
            var columns = await RowMatch.ColumnsAsync(conn, fullName, ct);
            object Bind(string name, object? value) => RowMatch.Bind(value, columns.GetValueOrDefault(name, (typeof(object), "")));
            // Eşleştirmede değer metin gider, sunucu sütun türüne çevirir (real = 0.1 gibi karşılaştırmalar tutsun)
            object Key(string name, object? value) => Bind(name, value) is var v && v is byte[] ? v : RowMatch.Text(v);
            // '=' işleci olmayan türler
            string Column(string name) => columns.GetValueOrDefault(name).Name is "json" or "xml" or "point" or "line" or "lseg" or "box" or "path" or "polygon" or "circle"
                ? $"{QuoteIdent(name)}::text"
                : QuoteIdent(name);
            // Anahtarsız tabloda aynı satırdan birkaç tane olabilir: yalnızca biri etkilensin
            bool single;
            await using (var keyless = new NpgsqlCommand("SELECT c.relkind = 'r' AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary) FROM pg_class c WHERE c.oid = to_regclass(@t)", conn, tx))
            {
                keyless.Parameters.AddWithValue("t", fullName);
                single = await keyless.ExecuteScalarAsync(ct) is true;
            }
            string Where(List<string> parts) => single
                ? $"ctid = (SELECT ctid FROM {fullName} WHERE {string.Join(" AND ", parts)} LIMIT 1)"
                : string.Join(" AND ", parts);

            foreach (var ins in request.Inserts)
            {
                await using var cmd = new NpgsqlCommand { Connection = conn, Transaction = tx };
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
                        AddValue(cmd, pn, Bind(kv.Key, kv.Value));
                    }
                    cmd.CommandText = $"INSERT INTO {fullName} ({string.Join(", ", colNames)}) VALUES ({string.Join(", ", pNames)})";
                }
                inserted += await cmd.ExecuteNonQueryAsync(ct);
            }

            foreach (var upd in request.Updates)
            {
                if (upd.Values.Count == 0) continue;
                await using var cmd = new NpgsqlCommand { Connection = conn, Transaction = tx };
                var i = 0;
                var setParts = new List<string>();
                foreach (var kv in upd.Values)
                {
                    var pn = $"@s{i++}";
                    setParts.Add($"{QuoteIdent(kv.Key)} = {pn}");
                    AddValue(cmd, pn, Bind(kv.Key, kv.Value));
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
                        AddValue(cmd, pn, Key(kv.Key, kv.Value));
                    }
                }
                cmd.CommandText = $"UPDATE {fullName} SET {string.Join(", ", setParts)} WHERE {Where(whereParts)}";
                var affected = await cmd.ExecuteNonQueryAsync(ct);
                RowMatch.RequireRow(affected);
                updated += affected;
            }

            foreach (var del in request.Deletes)
            {
                await using var cmd = new NpgsqlCommand { Connection = conn, Transaction = tx };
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
                        AddValue(cmd, pn, Key(kv.Key, kv.Value));
                    }
                }
                cmd.CommandText = $"DELETE FROM {fullName} WHERE {Where(whereParts)}";
                var affected = await cmd.ExecuteNonQueryAsync(ct);
                RowMatch.RequireRow(affected);
                deleted += affected;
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
