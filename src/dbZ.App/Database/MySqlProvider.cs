using System.Diagnostics;
using System.Globalization;
using System.Text;
using MySqlConnector;
using dbZ.Models;

namespace dbZ.Database;

/// <summary>MySQL ve MariaDB. Bu sistemlerde "şema" veritabanının kendisidir.</summary>
public sealed class MySqlProvider : IDatabaseProvider
{
    private static string BuildConnectionString(ConnectionProfile p, string? databaseOverride = null)
    {
        var sslMode = p.SslMode switch
        {
            "Disable" => MySqlSslMode.Disabled,
            "Require" => MySqlSslMode.Required,
            "VerifyFull" => MySqlSslMode.VerifyFull,
            _ => MySqlSslMode.Preferred,
        };
        return new MySqlConnectionStringBuilder
        {
            Server = p.Host,
            Port = (uint)(p.Port > 0 ? p.Port : 3306),
            UserID = p.Username,
            Password = p.Password ?? "",
            Database = !string.IsNullOrWhiteSpace(databaseOverride) ? databaseOverride : p.Database,
            SslMode = sslMode,
            // MySQL 8 şifresiz bağlantıda sunucunun açık anahtarını ister; TLS zorunluysa gerekmez
            AllowPublicKeyRetrieval = sslMode is MySqlSslMode.Disabled or MySqlSslMode.Preferred,
            ConnectionTimeout = 10,
            MaximumPoolSize = 10,
            AllowUserVariables = true,
            ConvertZeroDateTime = true,
            GuidFormat = MySqlGuidFormat.None,
        }.ConnectionString;
    }

    private static string Quote(string ident) => $"`{ident.Replace("`", "``")}`";

    private static async Task<MySqlConnection> OpenAsync(ConnectionProfile p, string? database, CancellationToken ct)
    {
        var conn = new MySqlConnection(BuildConnectionString(p, database));
        try
        {
            await conn.OpenAsync(ct);
            return conn;
        }
        catch
        {
            await conn.DisposeAsync();
            throw;
        }
    }

    /// <summary>Her satırı işlevle okur; information_schema tip farkları (MySQL / MariaDB) burada yutulur.</summary>
    private static async Task ForEachAsync(MySqlConnection conn, string sql, Action<MySqlDataReader> row, CancellationToken ct, params (string Name, object Value)[] args)
    {
        await using var cmd = new MySqlCommand(sql, conn);
        foreach (var (name, value) in args) cmd.Parameters.AddWithValue(name, value);
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct)) row(r);
    }

    private static string Text(MySqlDataReader r, int i) =>
        r.IsDBNull(i) ? "" : r.GetValue(i) is byte[] bytes ? Encoding.UTF8.GetString(bytes) : Convert.ToString(r.GetValue(i), CultureInfo.InvariantCulture) ?? "";

    private static long? Number(MySqlDataReader r, int i) => r.IsDBNull(i) ? null : Convert.ToInt64(r.GetValue(i), CultureInfo.InvariantCulture);

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await using var conn = await OpenAsync(profile, null, ct);
            var result = new ConnectionTestResult { Ok = true };
            await ForEachAsync(conn, "SELECT VERSION(), DATABASE(), CURRENT_USER()", r =>
            {
                var version = Text(r, 0);
                result.ServerVersion = version.Contains("MariaDB", StringComparison.OrdinalIgnoreCase) ? $"MariaDB {version}" : $"MySQL {version}";
                result.CurrentDatabase = Text(r, 1);
                result.CurrentUser = Text(r, 2);
            }, ct);
            result.LatencyMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new ConnectionTestResult { Ok = false, LatencyMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    public async Task<List<DatabaseInfo>> ListDatabasesAsync(ConnectionProfile profile, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, null, ct);
        var list = new List<DatabaseInfo>();
        await ForEachAsync(conn, """
            SELECT s.schema_name, SUM(t.data_length + t.index_length)
            FROM information_schema.schemata s
            LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name
            GROUP BY s.schema_name
            ORDER BY s.schema_name
            """, r => list.Add(new DatabaseInfo
        {
            Name = Text(r, 0),
            SizeBytes = Number(r, 1),
            IsDefault = string.Equals(Text(r, 0), profile.Database, StringComparison.OrdinalIgnoreCase),
        }), ct);
        return list;
    }

    public async Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, database, ct);
        var info = new SchemaInfo { Name = database };
        await ForEachAsync(conn, "SELECT table_type FROM information_schema.tables WHERE table_schema = @db", r =>
        {
            if (Text(r, 0).Contains("VIEW")) info.ViewCount++;
            else info.TableCount++;
        }, ct, ("@db", database));
        return [info];
    }

    public async Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, database, ct);
        var list = new List<DbObjectInfo>();
        await ForEachAsync(conn, """
            SELECT table_name, table_type, table_rows, data_length + index_length, table_comment
            FROM information_schema.tables WHERE table_schema = @db ORDER BY table_name
            """, r =>
        {
            var view = Text(r, 1).Contains("VIEW");
            list.Add(new DbObjectInfo
            {
                Kind = view ? "view" : "table",
                Schema = schema,
                Name = Text(r, 0),
                EstimatedRows = view ? null : Number(r, 2),
                SizeBytes = view ? null : Number(r, 3),
                Comment = view || Text(r, 4) == "" ? null : Text(r, 4),
            });
        }, ct, ("@db", schema));
        await ForEachAsync(conn, "SELECT routine_name, routine_type FROM information_schema.routines WHERE routine_schema = @db ORDER BY routine_name",
            r => list.Add(new DbObjectInfo { Kind = Text(r, 1) == "PROCEDURE" ? "procedure" : "function", Schema = schema, Name = Text(r, 0) }),
            ct, ("@db", schema));
        return list;
    }

    private static async Task<List<ForeignKeyInfo>> ForeignKeysAsync(MySqlConnection conn, string schema, string? table, CancellationToken ct)
    {
        var list = new List<ForeignKeyInfo>();
        await ForEachAsync(conn, $"""
            SELECT k.constraint_name, k.table_name, k.column_name, k.referenced_table_schema, k.referenced_table_name,
                   k.referenced_column_name, rc.delete_rule, rc.update_rule
            FROM information_schema.key_column_usage k
            JOIN information_schema.referential_constraints rc
              ON rc.constraint_schema = k.constraint_schema AND rc.constraint_name = k.constraint_name AND rc.table_name = k.table_name
            WHERE k.table_schema = @db AND k.referenced_table_name IS NOT NULL {(table == null ? "" : "AND k.table_name = @table")}
            ORDER BY k.constraint_name, k.ordinal_position
            """, r => list.Add(new ForeignKeyInfo
        {
            Name = Text(r, 0),
            FromSchema = schema,
            FromTable = Text(r, 1),
            FromColumn = Text(r, 2),
            ToSchema = Text(r, 3),
            ToTable = Text(r, 4),
            ToColumn = Text(r, 5),
            OnDelete = Text(r, 6),
            OnUpdate = Text(r, 7),
        }), ct, ("@db", schema), ("@table", table ?? ""));
        return list;
    }

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, database, ct);
        var structure = new TableStructure { Schema = schema, Table = table };

        await ForEachAsync(conn, "SELECT table_type, table_rows, data_length + index_length, data_length, index_length FROM information_schema.tables WHERE table_schema = @db AND table_name = @table", r =>
        {
            structure.Kind = Text(r, 0).Contains("VIEW") ? "view" : "table";
            structure.RowCount = Number(r, 1);
            structure.TotalSizeBytes = Number(r, 2);
            structure.DataSizeBytes = Number(r, 3);
            structure.IndexSizeBytes = Number(r, 4);
        }, ct, ("@db", schema), ("@table", table));

        await ForEachAsync(conn, """
            SELECT ordinal_position, column_name, data_type, column_type, is_nullable, column_default, column_key, extra,
                   character_maximum_length, numeric_precision, numeric_scale, column_comment
            FROM information_schema.columns WHERE table_schema = @db AND table_name = @table ORDER BY ordinal_position
            """, r =>
        {
            var length = Number(r, 8);
            structure.Columns.Add(new ColumnInfo
            {
                Ordinal = (int)(Number(r, 0) ?? 0),
                Name = Text(r, 1),
                RawType = Text(r, 2),
                // Yalın "timestamp" arayüzde SQL Server'ın rowversion'ıyla karışmasın
                // "tinyint" yalın haliyle arayüzde SQL Server'ın 0-255 aralığı sanılmasın
                DataType = Text(r, 3) switch { "timestamp" => "timestamp(0)", "tinyint" => "tinyint(4)", var t => t },
                IsNullable = Text(r, 4) == "YES",
                DefaultValue = r.IsDBNull(5) ? null : Text(r, 5),
                IsPrimaryKey = Text(r, 6) == "PRI",
                IsIdentity = Text(r, 7).Contains("auto_increment", StringComparison.OrdinalIgnoreCase),
                // "DEFAULT_GENERATED" ifade varsayılanıdır, hesaplanan sütun değil
                IsComputed = Text(r, 7).Contains("VIRTUAL GENERATED", StringComparison.OrdinalIgnoreCase) || Text(r, 7).Contains("STORED GENERATED", StringComparison.OrdinalIgnoreCase),
                MaxLength = length is > int.MaxValue ? int.MaxValue : (int?)length,
                Precision = (int?)Number(r, 9),
                Scale = (int?)Number(r, 10),
                Comment = Text(r, 11) == "" ? null : Text(r, 11),
            });
        }, ct, ("@db", schema), ("@table", table));

        structure.ForeignKeys = await ForeignKeysAsync(conn, schema, table, ct);
        foreach (var fk in structure.ForeignKeys)
        {
            var col = structure.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
            if (col == null) continue;
            col.IsForeignKey = true;
            col.ForeignSchema = fk.ToSchema;
            col.ForeignTable = fk.ToTable;
            col.ForeignColumn = fk.ToColumn;
        }

        await ForEachAsync(conn, """
            SELECT index_name, non_unique, index_type, column_name FROM information_schema.statistics
            WHERE table_schema = @db AND table_name = @table ORDER BY index_name <> 'PRIMARY', index_name, seq_in_index
            """, r =>
        {
            var name = Text(r, 0);
            var info = structure.Indexes.FirstOrDefault(i => i.Name == name);
            if (info == null)
            {
                info = new IndexInfo { Name = name, IsUnique = Number(r, 1) == 0, IsPrimary = name == "PRIMARY", Type = Text(r, 2) };
                structure.Indexes.Add(info);
            }
            info.Columns.Add(Text(r, 3));
        }, ct, ("@db", schema), ("@table", table));

        var kind = structure.Kind == "view" ? "VIEW" : "TABLE";
        await ForEachAsync(conn, $"SHOW CREATE {kind} {Quote(schema)}.{Quote(table)}", r => structure.Ddl = Text(r, 1) + ";", ct);
        return structure;
    }

    public async Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, database, ct);
        var diagram = new SchemaDiagram { Schema = schema };
        var tables = new Dictionary<string, DiagramTable>(StringComparer.Ordinal);
        await ForEachAsync(conn, """
            SELECT c.table_name, c.ordinal_position, c.column_name, c.data_type, c.is_nullable, c.column_key
            FROM information_schema.columns c
            JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
            WHERE c.table_schema = @db AND t.table_type = 'BASE TABLE'
            ORDER BY c.table_name, c.ordinal_position
            """, r =>
        {
            var name = Text(r, 0);
            if (!tables.TryGetValue(name, out var dt))
            {
                dt = new DiagramTable { Schema = schema, Name = name };
                tables[name] = dt;
                diagram.Tables.Add(dt);
            }
            dt.Columns.Add(new ColumnInfo
            {
                Ordinal = (int)(Number(r, 1) ?? 0),
                Name = Text(r, 2),
                DataType = Text(r, 3),
                IsNullable = Text(r, 4) == "YES",
                IsPrimaryKey = Text(r, 5) == "PRI",
            });
        }, ct, ("@db", schema));

        diagram.Relations = await ForeignKeysAsync(conn, schema, null, ct);
        foreach (var fk in diagram.Relations)
        {
            var col = tables.GetValueOrDefault(fk.FromTable)?.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
            if (col != null) col.IsForeignKey = true;
        }
        return diagram;
    }

    public async Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, database, ct);
        var map = new Dictionary<string, CompletionItem>(StringComparer.Ordinal);
        await ForEachAsync(conn, """
            SELECT c.table_name, t.table_type, c.column_name
            FROM information_schema.columns c
            JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
            WHERE c.table_schema = @db ORDER BY c.table_name, c.ordinal_position
            """, r =>
        {
            var name = Text(r, 0);
            if (!map.TryGetValue(name, out var item))
                map[name] = item = new CompletionItem { Schema = database, Table = name, Kind = Text(r, 1).Contains("VIEW") ? "view" : "table" };
            item.Columns.Add(Text(r, 2));
        }, ct, ("@db", database));
        return map.Values.ToList();
    }

    public async Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var result = new QueryResult { RequestId = requestId, StatementType = ReaderHelper.DetectStatementType(sql) };
        try
        {
            await using var lease = await QuerySessions.LeaseAsync(async () => await OpenAsync(profile, database, ct), ct);
            var conn = (MySqlConnection)lease.Connection;
            MySqlInfoMessageEventHandler info = (_, e) => { foreach (var error in e.Errors) result.Messages.Add(error.Message); };
            conn.InfoMessage += info;
            lease.OnRelease(() => conn.InfoMessage -= info);
            if (lease.Renewed) result.Messages.Add(Msg.T("Bağlantı yenilendi: açık işlem ve geçici tablolar kayboldu.", "Connection renewed: the open transaction and temporary tables were lost."));
            await using var cmd = new MySqlCommand(sql, conn) { CommandTimeout = 0 };
            try
            {
                await using var reader = await cmd.ExecuteReaderAsync(ct);
                // Tüm sonuçlar tüketilir: sonraki deyimlerdeki hatalar da görünsün
                var taken = false;
                do
                {
                    if (!taken && reader.FieldCount > 0)
                    {
                        (result.Columns, result.Rows, result.Truncated) = ReaderHelper.ReadResultSet(reader, maxRows, ct);
                        result.RowCount = result.Rows.Count;
                        taken = true;
                    }
                }
                while (await reader.NextResultAsync(ct));
                result.AffectedRows = reader.RecordsAffected;
            }
            catch (MySqlException ex) when (!lease.Persistent && conn.State == System.Data.ConnectionState.Open)
            {
                // Yarım kalan işlem hemen geri alınır; içe aktarmada Excel satır numarası eklenir
                var row = await RecoverAsync(conn);
                if (row == null) throw;
                throw new InvalidOperationException(Msg.T($"Excel satır {row}: {ex.Message}", $"Excel row {row}: {ex.Message}"), ex);
            }
            result.ElapsedMs = sw.ElapsedMilliseconds;
            result.Messages.Add(result.Columns.Count > 0
                ? Msg.Rows(result.RowCount, result.ElapsedMs, result.Truncated)
                : Msg.Done(result.ElapsedMs, result.AffectedRows));
            return result;
        }
        catch (Exception ex)
        {
            var cancelled = ct.IsCancellationRequested;
            return new QueryResult
            {
                RequestId = requestId,
                Ok = false,
                Cancelled = cancelled,
                ElapsedMs = sw.ElapsedMilliseconds,
                Error = cancelled ? Msg.T("Sorgu iptal edildi.", "Query cancelled.") : ex.Message,
            };
        }
    }

    private static async Task<string?> RecoverAsync(MySqlConnection conn)
    {
        try
        {
            await using var cmd = new MySqlCommand("ROLLBACK; SELECT @dbz_row", conn);
            var value = await cmd.ExecuteScalarAsync(CancellationToken.None);
            return value is null or DBNull ? null : Convert.ToString(value, CultureInfo.InvariantCulture);
        }
        catch
        {
            return null;
        }
    }

    public async Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var reqId = request.RequestId ?? Guid.NewGuid().ToString("N");
        var pageSize = Math.Clamp(request.PageSize, 10, 10000);
        var offset = (long)(Math.Max(1, request.Page) - 1) * pageSize;
        var fullName = $"{Quote(request.Schema)}.{Quote(request.Table)}";
        var where = string.IsNullOrWhiteSpace(request.Filter) ? "" : $" WHERE {request.Filter}";
        static string Dir(string? d) => string.Equals(d, "DESC", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC";
        var sorts = request.Sorts is { Count: > 0 }
            ? request.Sorts.Where(s => !string.IsNullOrWhiteSpace(s.Column)).Select(s => $"{Quote(s.Column)} {Dir(s.Dir)}").ToList()
            : !string.IsNullOrWhiteSpace(request.OrderBy) ? [$"{Quote(request.OrderBy)} {Dir(request.OrderDir)}"] : [];
        var order = sorts.Count > 0 ? $" ORDER BY {string.Join(", ", sorts)}" : "";

        try
        {
            await using var conn = await OpenAsync(profile, request.Database, ct);
            var result = new QueryResult { RequestId = reqId, StatementType = "SELECT" };
            await using (var cmd = new MySqlCommand($"SELECT * FROM {fullName}{where}{order} LIMIT {offset}, {pageSize}", conn) { CommandTimeout = 0 })
            await using (var reader = await cmd.ExecuteReaderAsync(ct))
            {
                (result.Columns, result.Rows, result.Truncated) = ReaderHelper.ReadResultSet(reader, pageSize, ct);
            }
            result.RowCount = result.Rows.Count;
            try
            {
                await using var count = new MySqlCommand($"SELECT COUNT(*) FROM {fullName}{where}", conn) { CommandTimeout = 10 };
                result.TotalCount = Convert.ToInt64(await count.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
            }
            catch { }
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new QueryResult { RequestId = reqId, Ok = false, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    /// <summary>Yalnızca SQL önizlemesi içindir; gerçek yazma parametreyle yapılır.</summary>
    private static string Literal(object? value) => ReaderHelper.UnwrapJsonValue(value) switch
    {
        null or DBNull => "NULL",
        bool b => b ? "TRUE" : "FALSE",
        long or int or decimal or double => Convert.ToString(ReaderHelper.UnwrapJsonValue(value), CultureInfo.InvariantCulture)!,
        var v => $"'{v.ToString()!.Replace("\\", "\\\\").Replace("'", "''")}'",
    };

    public async Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var fullName = $"{Quote(request.Schema)}.{Quote(request.Table)}";
        var preview = new StringBuilder();
        var commands = new List<(char Kind, string Sql, List<object> Args)>();
        var columns = new Dictionary<string, (Type Type, string Name)>();
        (Type, string) Kind(string name) => columns.GetValueOrDefault(name, (typeof(object), ""));

        // Aynı deyim hem parametreli (çalıştırma) hem sabitli (önizleme) üretilir
        void Add(char kind, Func<Func<string, object?, string>, string> build)
        {
            var args = new List<object>();
            var sql = build((name, value) =>
            {
                args.Add(RowMatch.Bind(value, Kind(name)));
                return $"@p{args.Count - 1}";
            });
            commands.Add((kind, sql, args));
            preview.AppendLine(build((_, value) => Literal(value)) + ";");
        }

        static bool IsNull(object? v) => ReaderHelper.UnwrapJsonValue(v) is null or DBNull;
        string Match(string name, object? raw, Func<string, object?, string> value)
        {
            var column = Quote(name);
            if (IsNull(raw)) return $"{column} IS NULL";
            var p = value(name, raw);
            return Kind(name).Item2 switch
            {
                // FLOAT ekrana yuvarlanmış gelir, birebir eşitlik tutmaz
                "float" => $"ABS({column} - {p}) <= ABS({value(name, raw)}) * 0.000005",
                "json" => $"CAST({column} AS CHAR) = {p}",
                _ => $"{column} = {p}",
            };
        }
        string Where(Dictionary<string, object?> keys, Func<string, object?, string> value) =>
            string.Join(" AND ", keys.Select(kv => Match(kv.Key, kv.Value, value)).ToList());

        void Build()
        {

        foreach (var ins in request.Inserts)
            Add('i', v => $"INSERT INTO {fullName} ({string.Join(", ", ins.Keys.Select(Quote))}) VALUES ({string.Join(", ", ins.Select(kv => v(kv.Key, kv.Value)).ToList())})");
        foreach (var upd in request.Updates.Where(u => u.Values.Count > 0))
            Add('u', v =>
            {
                var sets = string.Join(", ", upd.Values.Select(kv => $"{Quote(kv.Key)} = {v(kv.Key, kv.Value)}").ToList());
                return $"UPDATE {fullName} SET {sets} WHERE {Where(upd.Keys, v)} LIMIT 1";
            });
        foreach (var del in request.Deletes)
            Add('d', v => $"DELETE FROM {fullName} WHERE {Where(del, v)} LIMIT 1");
        }

        if (previewOnly)
        {
            Build();
            return new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };
        }

        try
        {
            await using var conn = await OpenAsync(profile, request.Database, ct);
            columns = await RowMatch.ColumnsAsync(conn, fullName, ct);
            Build();
            await using var tx = await conn.BeginTransactionAsync(ct);
            var result = new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };
            foreach (var (kind, sql, args) in commands)
            {
                await using var cmd = new MySqlCommand(sql, conn, tx);
                for (var i = 0; i < args.Count; i++) cmd.Parameters.AddWithValue($"@p{i}", args[i]);
                var affected = await cmd.ExecuteNonQueryAsync(ct);
                if (kind != 'i') RowMatch.RequireRow(affected);
                if (kind == 'i') result.Inserted += affected;
                else if (kind == 'u') result.Updated += affected;
                else result.Deleted += affected;
            }
            await tx.CommitAsync(ct);
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new DataChangesResult { Ok = false, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message, PreviewSql = preview.ToString() };
        }
    }
}
