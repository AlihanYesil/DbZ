using System.Diagnostics;
using System.Globalization;
using System.Text;
using Microsoft.Data.Sqlite;
using dbZ.Models;

namespace dbZ.Database;

/// <summary>SQLite dosyası. Profilde Host = dosya yolu; tek "veritabanı" ve şema: main.</summary>
public sealed class SqliteProvider : IDatabaseProvider
{
    private const string Main = "main";

    private static async Task<SqliteConnection> OpenAsync(ConnectionProfile p, CancellationToken ct)
    {
        if (!File.Exists(p.Host)) throw new FileNotFoundException(Msg.T($"SQLite dosyası bulunamadı: {p.Host}", $"SQLite file not found: {p.Host}"));
        var conn = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = p.Host,
            Mode = SqliteOpenMode.ReadWrite, // olmayan dosya sessizce oluşturulmasın
            ForeignKeys = true,
            Pooling = false, // dosya kilidi açık kalmasın
            DefaultTimeout = 10,
        }.ConnectionString);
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

    private static string Quote(string ident) => $"\"{ident.Replace("\"", "\"\"")}\"";

    private static List<object?[]> Read(SqliteConnection conn, string sql, params (string Name, object Value)[] args)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, value) in args) cmd.Parameters.AddWithValue(name, value);
        using var reader = cmd.ExecuteReader();
        var rows = new List<object?[]>();
        while (reader.Read())
        {
            var row = new object?[reader.FieldCount];
            for (var i = 0; i < row.Length; i++) row[i] = reader.IsDBNull(i) ? null : reader.GetValue(i);
            rows.Add(row);
        }
        return rows;
    }

    private static string Text(object? v) => Convert.ToString(v, CultureInfo.InvariantCulture) ?? "";
    private static long Number(object? v) => v == null ? 0 : Convert.ToInt64(v, CultureInfo.InvariantCulture);

    private const string Objects = "SELECT type, name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name";

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await using var conn = await OpenAsync(profile, ct);
            Read(conn, "SELECT name FROM sqlite_master LIMIT 1"); // SQLite olmayan dosya burada hata verir
            return new ConnectionTestResult
            {
                Ok = true,
                ServerVersion = $"SQLite {conn.ServerVersion}",
                CurrentDatabase = Path.GetFileName(profile.Host),
                CurrentUser = "yerel dosya",
                LatencyMs = sw.ElapsedMilliseconds,
            };
        }
        catch (Exception ex)
        {
            return new ConnectionTestResult { Ok = false, LatencyMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    public async Task<List<DatabaseInfo>> ListDatabasesAsync(ConnectionProfile profile, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        return [new DatabaseInfo { Name = Main, SizeBytes = new FileInfo(profile.Host).Length, IsDefault = true }];
    }

    public async Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var objects = Read(conn, Objects);
        return [new SchemaInfo { Name = Main, TableCount = objects.Count(o => Text(o[0]) == "table"), ViewCount = objects.Count(o => Text(o[0]) == "view") }];
    }

    public async Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        return Read(conn, Objects).Select(o => new DbObjectInfo { Kind = Text(o[0]), Schema = Main, Name = Text(o[1]) }).ToList();
    }

    private static List<ColumnInfo> Columns(SqliteConnection conn, string table)
    {
        // hidden: 0 normal, 1 sanal tablo gizli sütunu, 2/3 hesaplanan sütun
        var rows = Read(conn, "SELECT cid, name, type, \"notnull\", dflt_value, pk, hidden FROM pragma_table_xinfo(@t) WHERE hidden <> 1", ("@t", table));
        var pkCount = rows.Count(r => Number(r[5]) > 0);
        return rows.Select(r =>
        {
            var declared = Text(r[2]);
            var lower = declared.ToLowerInvariant();
            return new ColumnInfo
            {
                Ordinal = (int)Number(r[0]) + 1,
                Name = Text(r[1]),
                RawType = declared,
                // SQLite tam sayıları 64 bittir ve metin uzunluğunu zorlamaz; arayüz bu sınırları uygulamasın
                DataType = lower is "int" or "integer" or "tinyint" or "smallint" ? "bigint"
                    : lower.Contains("char(") ? lower[..lower.IndexOf('(')]
                    : declared.Length == 0 ? "any" : declared,
                IsNullable = Number(r[3]) == 0 && Number(r[5]) == 0,
                DefaultValue = r[4] == null ? null : Text(r[4]),
                IsPrimaryKey = Number(r[5]) > 0,
                IsIdentity = Number(r[5]) > 0 && pkCount == 1 && lower == "integer",
                IsComputed = Number(r[6]) is 2 or 3,
            };
        }).ToList();
    }

    private static List<ForeignKeyInfo> ForeignKeys(SqliteConnection conn, string table) =>
        Read(conn, "SELECT id, \"table\", \"from\", \"to\", on_delete, on_update FROM pragma_foreign_key_list(@t) ORDER BY id, seq", ("@t", table))
            .Select(r => new ForeignKeyInfo
            {
                Name = $"fk_{table}_{Number(r[0])}",
                FromSchema = Main,
                FromTable = table,
                FromColumn = Text(r[2]),
                ToSchema = Main,
                ToTable = Text(r[1]),
                ToColumn = Text(r[3]),
                OnDelete = Text(r[4]),
                OnUpdate = Text(r[5]),
            })
            .ToList();

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var structure = new TableStructure { Schema = Main, Table = table, Columns = Columns(conn, table) };
        var master = Read(conn, "SELECT type, sql FROM sqlite_master WHERE name = @t", ("@t", table)).FirstOrDefault();
        structure.Kind = Text(master?[0]) == "view" ? "view" : "table";

        structure.ForeignKeys = ForeignKeys(conn, table);
        foreach (var fk in structure.ForeignKeys)
        {
            var col = structure.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
            if (col == null) continue;
            col.IsForeignKey = true;
            col.ForeignSchema = Main;
            col.ForeignTable = fk.ToTable;
            col.ForeignColumn = fk.ToColumn;
        }

        foreach (var index in Read(conn, "SELECT name, \"unique\", origin FROM pragma_index_list(@t)", ("@t", table)))
        {
            structure.Indexes.Add(new IndexInfo
            {
                Name = Text(index[0]),
                IsUnique = Number(index[1]) == 1,
                IsPrimary = Text(index[2]) == "pk",
                Type = "BTREE",
                Columns = Read(conn, "SELECT name FROM pragma_index_info(@i) ORDER BY seqno", ("@i", Text(index[0]))).Select(r => Text(r[0])).ToList(),
            });
        }

        var ddl = new StringBuilder(Text(master?[1])).Append(';');
        foreach (var extra in Read(conn, "SELECT sql FROM sqlite_master WHERE tbl_name = @t AND type IN ('index','trigger') AND sql IS NOT NULL", ("@t", table)))
            ddl.Append("\n\n").Append(Text(extra[0])).Append(';');
        structure.Ddl = ddl.ToString();

        if (structure.Kind == "table")
            structure.RowCount = Number(Read(conn, $"SELECT COUNT(*) FROM {Quote(table)}")[0][0]);
        return structure;
    }

    public async Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var diagram = new SchemaDiagram { Schema = Main };
        foreach (var o in Read(conn, Objects).Where(o => Text(o[0]) == "table"))
        {
            var name = Text(o[1]);
            var table = new DiagramTable { Schema = Main, Name = name, Columns = Columns(conn, name) };
            foreach (var fk in ForeignKeys(conn, name))
            {
                diagram.Relations.Add(fk);
                var col = table.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
                if (col != null) col.IsForeignKey = true;
            }
            diagram.Tables.Add(table);
        }
        return diagram;
    }

    public async Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        return Read(conn, Objects)
            .Select(o =>
            {
                var item = new CompletionItem { Schema = Main, Table = Text(o[1]), Kind = Text(o[0]) };
                try { item.Columns = Columns(conn, item.Table).Select(c => c.Name).ToList(); }
                catch (SqliteException) { } // bozuk bir view diğerlerini engellemesin
                return item;
            })
            .ToList();
    }

    /// <summary>Uzun süren sorgu iptal edilebilsin diye SQLite'a kesme sinyali gönderilir.</summary>
    private static CancellationTokenRegistration Interrupt(SqliteConnection conn, CancellationToken ct) =>
        ct.Register(() => SQLitePCL.raw.sqlite3_interrupt(conn.Handle));

    public async Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var result = new QueryResult { RequestId = requestId, StatementType = ReaderHelper.DetectStatementType(sql) };
        try
        {
            await using var lease = await QuerySessions.LeaseAsync(async () => await OpenAsync(profile, ct), ct);
            var conn = (SqliteConnection)lease.Connection;
            if (lease.Renewed) result.Messages.Add(Msg.T("Bağlantı yenilendi: açık işlem ve geçici tablolar kayboldu.", "Connection renewed: the open transaction and temporary tables were lost."));
            using var reg = Interrupt(conn, ct);
            try
            {
                using var cmd = conn.CreateCommand();
                cmd.CommandText = sql;
                cmd.CommandTimeout = 30;
                using var reader = cmd.ExecuteReader();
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
                while (reader.NextResult());
                reader.Close();
                result.AffectedRows = reader.RecordsAffected;
            }
            catch (SqliteException ex) when (sql.Contains("_dbz_r"))
            {
                // İçe aktarma: hatalı Excel satırı işlem geri alınmadan okunur
                string? row = null;
                try { row = Text(Read(conn, "SELECT r FROM temp._dbz_r")[0][0]); } catch { }
                if (string.IsNullOrEmpty(row) || row == "0") throw;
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

    public async Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var reqId = request.RequestId ?? Guid.NewGuid().ToString("N");
        var pageSize = Math.Clamp(request.PageSize, 10, 10000);
        var offset = (long)(Math.Max(1, request.Page) - 1) * pageSize;
        var table = Quote(request.Table);
        var where = string.IsNullOrWhiteSpace(request.Filter) ? "" : $" WHERE {request.Filter}";
        static string Dir(string? d) => string.Equals(d, "DESC", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC";
        var sorts = request.Sorts is { Count: > 0 }
            ? request.Sorts.Where(s => !string.IsNullOrWhiteSpace(s.Column)).Select(s => $"{Quote(s.Column)} {Dir(s.Dir)}").ToList()
            : !string.IsNullOrWhiteSpace(request.OrderBy) ? [$"{Quote(request.OrderBy)} {Dir(request.OrderDir)}"] : [];
        var order = sorts.Count > 0 ? $" ORDER BY {string.Join(", ", sorts)}" : "";

        try
        {
            await using var conn = await OpenAsync(profile, ct);
            using var reg = Interrupt(conn, ct);
            var result = new QueryResult { RequestId = reqId, StatementType = "SELECT" };
            using (var cmd = conn.CreateCommand())
            {
                cmd.CommandText = $"SELECT * FROM {table}{where}{order} LIMIT {pageSize} OFFSET {offset}";
                using var reader = cmd.ExecuteReader();
                (result.Columns, result.Rows, result.Truncated) = ReaderHelper.ReadResultSet(reader, pageSize, ct);
            }
            result.RowCount = result.Rows.Count;
            result.TotalCount = Number(Read(conn, $"SELECT COUNT(*) FROM {table}{where}")[0][0]);
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new QueryResult { RequestId = reqId, Ok = false, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    /// <summary>Microsoft.Data.Sqlite decimal'i metin olarak bağlar; sayı olarak yazılmalı.</summary>
    private static object Param(object? value) => ReaderHelper.UnwrapJsonValue(value) switch
    {
        null => DBNull.Value,
        decimal m => (double)m,
        var v => v,
    };

    private static string Literal(object? value) => ReaderHelper.UnwrapJsonValue(value) switch
    {
        null or DBNull => "NULL",
        bool b => b ? "TRUE" : "FALSE",
        long or int or decimal or double => Convert.ToString(ReaderHelper.UnwrapJsonValue(value), CultureInfo.InvariantCulture)!,
        var v => $"'{v.ToString()!.Replace("'", "''")}'",
    };

    public async Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var table = Quote(request.Table);
        var preview = new StringBuilder();
        try
        {
            await using var conn = await OpenAsync(profile, ct);
            var hasKey = Columns(conn, request.Table).Any(c => c.IsPrimaryKey);
            var commands = new List<(char Kind, string Sql, List<object> Args)>();

            var columns = await RowMatch.ColumnsAsync(conn, table, ct);
            (Type, string) Kind(string name) => columns.GetValueOrDefault(name, (typeof(object), ""));

            void Add(char kind, Func<Func<string, object?, string>, string> build)
            {
                var args = new List<object>();
                var sql = build((name, value) =>
                {
                    var bound = RowMatch.Bind(value, Kind(name));
                    args.Add(bound is byte[] ? bound : Param(value));
                    return $"@p{args.Count - 1}";
                });
                commands.Add((kind, sql, args));
                preview.AppendLine(build((_, value) => Literal(value)) + ";");
            }

            string Match(string name, object? raw, Func<string, object?, string> value)
            {
                var column = Quote(name);
                if (ReaderHelper.UnwrapJsonValue(raw) is null or DBNull) return $"{column} IS NULL";
                var exact = $"{column} = {value(name, raw)}";
                // tarih metni "…10:00:00.000" gibi saklanmış olabilir
                return Kind(name).Item2.Contains("date") || Kind(name).Item2.Contains("time")
                    ? $"({exact} OR julianday({column}) = julianday({value(name, raw)}))"
                    : exact;
            }

            string Where(Dictionary<string, object?> keys, Func<string, object?, string> value)
            {
                var match = string.Join(" AND ", keys.Select(kv => Match(kv.Key, kv.Value, value)).ToList());
                // Anahtarsız tabloda aynı satırdan birkaç tane olabilir: yalnızca biri etkilensin
                return hasKey ? match : $"rowid = (SELECT rowid FROM {table} WHERE {match} LIMIT 1)";
            }

            foreach (var ins in request.Inserts)
                Add('i', v => ins.Count == 0
                    ? $"INSERT INTO {table} DEFAULT VALUES"
                    : $"INSERT INTO {table} ({string.Join(", ", ins.Keys.Select(Quote))}) VALUES ({string.Join(", ", ins.Select(kv => v(kv.Key, kv.Value)).ToList())})");
            foreach (var upd in request.Updates.Where(u => u.Values.Count > 0))
                Add('u', v =>
                {
                    var sets = string.Join(", ", upd.Values.Select(kv => $"{Quote(kv.Key)} = {v(kv.Key, kv.Value)}").ToList());
                    return $"UPDATE {table} SET {sets} WHERE {Where(upd.Keys, v)}";
                });
            foreach (var del in request.Deletes)
                Add('d', v => $"DELETE FROM {table} WHERE {Where(del, v)}");

            if (previewOnly) return new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };

            await using var tx = (SqliteTransaction)await conn.BeginTransactionAsync(ct);
            var result = new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };
            foreach (var (kind, sql, args) in commands)
            {
                using var cmd = conn.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = sql;
                for (var i = 0; i < args.Count; i++) cmd.Parameters.AddWithValue($"@p{i}", args[i]);
                var affected = cmd.ExecuteNonQuery();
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
