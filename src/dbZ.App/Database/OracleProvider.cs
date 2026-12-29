using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using dbZ.Models;
using Oracle.ManagedDataAccess.Client;

namespace dbZ.Database;

/// <summary>Oracle. Profilde Database = servis adı (ör. FREEPDB1); şema = kullanıcı.</summary>
public sealed class OracleProvider : IDatabaseProvider
{
    internal static string ConnectionString(ConnectionProfile p)
    {
        var builder = new OracleConnectionStringBuilder
        {
            DataSource = $"(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST={p.Host})(PORT={(p.Port > 0 ? p.Port : 1521)}))(CONNECT_DATA=(SERVICE_NAME={p.Database})))",
            UserID = p.Username,
            Password = p.Password ?? "",
            ConnectionTimeout = 10,
        };
        if (p.Username.Equals("sys", StringComparison.OrdinalIgnoreCase)) builder.DBAPrivilege = "SYSDBA";
        return builder.ConnectionString;
    }

    private static async Task<OracleConnection> OpenAsync(ConnectionProfile p, CancellationToken ct)
    {
        var conn = new OracleConnection(ConnectionString(p));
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

    private static string Quote(string ident) => $"\"{ident.Replace("\"", "")}\"";

    private static OracleCommand Command(OracleConnection conn, string sql, params (string Name, object? Value)[] args)
    {
        var cmd = conn.CreateCommand();
        cmd.BindByName = true;
        cmd.CommandText = sql;
        cmd.InitialLONGFetchSize = -1; // view ve sütun varsayılanı LONG tipindedir
        foreach (var (name, value) in args) cmd.Parameters.Add(new OracleParameter(name, value ?? DBNull.Value));
        return cmd;
    }

    private static async Task<List<object?[]>> ReadAsync(OracleConnection conn, CancellationToken ct, string sql, params (string Name, object? Value)[] args)
    {
        await using var cmd = Command(conn, sql, args);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        var rows = new List<object?[]>();
        while (await reader.ReadAsync(ct))
        {
            var row = new object?[reader.FieldCount];
            for (var i = 0; i < row.Length; i++) row[i] = reader.IsDBNull(i) ? null : reader.GetValue(i);
            rows.Add(row);
        }
        return rows;
    }

    private static async Task RunAsync(OracleConnection conn, CancellationToken ct, string sql)
    {
        await using var cmd = Command(conn, sql);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static string Text(object? v) => Convert.ToString(v, CultureInfo.InvariantCulture) ?? "";
    private static long? Number(object? v) => v == null ? null : Convert.ToInt64(v, CultureInfo.InvariantCulture);

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            await using var conn = await OpenAsync(profile, ct);
            var row = (await ReadAsync(conn, ct, "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA'), SYS_CONTEXT('USERENV','DB_NAME') FROM dual"))[0];
            return new ConnectionTestResult
            {
                Ok = true,
                ServerVersion = $"Oracle {conn.ServerVersion}",
                CurrentDatabase = Text(row[1]),
                CurrentUser = Text(row[0]),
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
        return [new DatabaseInfo { Name = profile.Database, IsDefault = true }];
    }

    // Oracle'ın kendi şemaları listede kalabalık etmesin
    private const string UserSchemas = "SELECT username FROM all_users WHERE oracle_maintained = 'N' OR username = USER";

    public async Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var rows = await ReadAsync(conn, ct, $"""
            SELECT u.username,
                   COUNT(CASE WHEN o.object_type = 'TABLE' THEN 1 END),
                   COUNT(CASE WHEN o.object_type IN ('VIEW','MATERIALIZED VIEW') THEN 1 END)
            FROM ({UserSchemas}) u
            LEFT JOIN all_objects o ON o.owner = u.username
            GROUP BY u.username
            HAVING COUNT(o.object_name) > 0 OR u.username = USER
            ORDER BY CASE WHEN u.username = USER THEN 0 ELSE 1 END, u.username
            """);
        return rows.Select(r => new SchemaInfo { Name = Text(r[0]), TableCount = (int)Number(r[1])!.Value, ViewCount = (int)Number(r[2])!.Value }).ToList();
    }

    public async Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var rows = await ReadAsync(conn, ct, """
            SELECT o.object_type, o.object_name, t.num_rows
            FROM all_objects o
            LEFT JOIN all_tables t ON t.owner = o.owner AND t.table_name = o.object_name
            WHERE o.owner = :s AND o.object_type IN ('TABLE','VIEW','MATERIALIZED VIEW','FUNCTION','PROCEDURE','PACKAGE','SEQUENCE','TRIGGER')
              AND NOT (o.object_type = 'SEQUENCE' AND o.generated = 'Y')
              AND o.object_name NOT LIKE 'BIN$%' AND o.secondary = 'N'
              AND NOT (o.object_type = 'TABLE' AND EXISTS (SELECT 1 FROM all_mviews m WHERE m.owner = o.owner AND m.mview_name = o.object_name))
            ORDER BY o.object_name
            """, ("s", schema));
        return rows.Select(r => new DbObjectInfo
        {
            Kind = Text(r[0]) switch { "TABLE" => "table", "VIEW" => "view", "MATERIALIZED VIEW" => "matview", "PROCEDURE" => "procedure", "PACKAGE" => "package", "SEQUENCE" => "sequence", "TRIGGER" => "trigger", _ => "function" },
            Schema = schema,
            Name = Text(r[1]),
            EstimatedRows = Number(r[2]),
        }).ToList();
    }

    private static string TypeText(string type, object? length, object? precision, object? scale) => type switch
    {
        "NUMBER" when precision != null => Number(scale) > 0 ? $"NUMBER({precision},{scale})" : $"NUMBER({precision})",
        "VARCHAR2" or "NVARCHAR2" or "CHAR" or "NCHAR" => $"{type}({length})",
        "RAW" => $"RAW({length})",
        _ => type,
    };

    private const string ColumnSql = """
        SELECT c.table_name, c.column_name, c.data_type, c.char_length, c.data_precision, c.data_scale, c.nullable, c.data_default,
               c.column_id, c.identity_column,
               (SELECT COUNT(*) FROM all_constraints k JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name
                WHERE k.owner = c.owner AND k.table_name = c.table_name AND k.constraint_type = 'P' AND kc.column_name = c.column_name)
        FROM all_tab_columns c
        WHERE c.owner = :s
        """;

    private static ColumnInfo Column(object?[] r)
    {
        var type = Text(r[2]);
        var full = TypeText(type, r[3], r[4], r[5]);
        return new ColumnInfo
        {
            Ordinal = (int)(Number(r[8]) ?? 0),
            Name = Text(r[1]),
            // arayüzün değer denetimi ortak tip adlarını bilir
            DataType = full,
            RawType = full,
            IsNullable = Text(r[6]) == "Y",
            DefaultValue = r[7] == null ? null : Text(r[7]).Trim(),
            IsIdentity = Text(r[9]) == "YES",
            IsPrimaryKey = Number(r[10]) > 0,
        };
    }

    private const string ForeignKeySql = """
        SELECT k.constraint_name, k.table_name, kc.column_name, r.owner, r.table_name, rc.column_name, k.delete_rule
        FROM all_constraints k
        JOIN all_cons_columns kc ON kc.owner = k.owner AND kc.constraint_name = k.constraint_name
        JOIN all_constraints r ON r.owner = k.r_owner AND r.constraint_name = k.r_constraint_name
        JOIN all_cons_columns rc ON rc.owner = r.owner AND rc.constraint_name = r.constraint_name AND rc.position = kc.position
        WHERE k.owner = :s AND k.constraint_type = 'R'
        """;

    private static ForeignKeyInfo ForeignKey(string schema, object?[] r) => new()
    {
        Name = Text(r[0]),
        FromSchema = schema,
        FromTable = Text(r[1]),
        FromColumn = Text(r[2]),
        ToSchema = Text(r[3]),
        ToTable = Text(r[4]),
        ToColumn = Text(r[5]),
        OnDelete = Text(r[6]),
        OnUpdate = "NO ACTION",
    };

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        (string, object?)[] args = [("s", schema), ("t", table)];
        var type = Text((await ReadAsync(conn, ct, "SELECT object_type FROM all_objects WHERE owner = :s AND object_name = :t AND object_type IN ('TABLE','VIEW','MATERIALIZED VIEW') ORDER BY CASE object_type WHEN 'MATERIALIZED VIEW' THEN 0 ELSE 1 END", args)).FirstOrDefault()?[0]);
        var structure = new TableStructure
        {
            Schema = schema,
            Table = table,
            Kind = type == "VIEW" ? "view" : type == "MATERIALIZED VIEW" ? "matview" : "table",
            Columns = (await ReadAsync(conn, ct, ColumnSql + " AND c.table_name = :t ORDER BY c.column_id", args)).Select(Column).ToList(),
        };

        structure.ForeignKeys = (await ReadAsync(conn, ct, ForeignKeySql + " AND k.table_name = :t ORDER BY k.constraint_name, kc.position", args)).Select(r => ForeignKey(schema, r)).ToList();
        foreach (var fk in structure.ForeignKeys)
        {
            var col = structure.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
            if (col == null) continue;
            col.IsForeignKey = true;
            col.ForeignSchema = fk.ToSchema;
            col.ForeignTable = fk.ToTable;
            col.ForeignColumn = fk.ToColumn;
        }

        var indexes = await ReadAsync(conn, ct, """
            SELECT i.index_name, i.uniqueness, i.index_type, ic.column_name,
                   (SELECT COUNT(*) FROM all_constraints k WHERE k.owner = i.table_owner AND k.table_name = i.table_name AND k.constraint_type = 'P' AND k.index_name = i.index_name)
            FROM all_indexes i
            JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name
            WHERE i.table_owner = :s AND i.table_name = :t
            ORDER BY i.index_name, ic.column_position
            """, args);
        structure.Indexes = indexes.GroupBy(r => Text(r[0])).Select(g => new IndexInfo
        {
            Name = g.Key,
            IsUnique = Text(g.First()[1]) == "UNIQUE",
            IsPrimary = Number(g.First()[4]) > 0,
            Type = Text(g.First()[2]),
            Columns = g.Select(r => Text(r[3])).ToList(),
        }).ToList();

        try
        {
            var kind = type == "VIEW" ? "VIEW" : type == "MATERIALIZED VIEW" ? "MATERIALIZED_VIEW" : "TABLE";
            structure.Ddl = Text((await ReadAsync(conn, ct, "SELECT DBMS_METADATA.GET_DDL(:k, :t, :s) FROM dual", ("k", kind), ("t", table), ("s", schema)))[0][0]).Trim();
        }
        catch (OracleException ex)
        {
            structure.Ddl = Msg.T($"-- DDL okunamadı: {ex.Message}", $"-- Could not read DDL: {ex.Message}"); // başka şema için SELECT_CATALOG_ROLE gerekir
        }

        if (structure.Kind == "table")
            structure.RowCount = Number((await ReadAsync(conn, ct, "SELECT num_rows FROM all_tables WHERE owner = :s AND table_name = :t", args)).FirstOrDefault()?[0]);
        return structure;
    }

    public async Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var columns = await ReadAsync(conn, ct, ColumnSql + " AND c.table_name IN (SELECT table_name FROM all_tables WHERE owner = :s) AND c.table_name NOT LIKE 'BIN$%' ORDER BY c.table_name, c.column_id", ("s", schema));
        var diagram = new SchemaDiagram
        {
            Schema = schema,
            Tables = columns.GroupBy(r => Text(r[0])).Select(g => new DiagramTable { Schema = schema, Name = g.Key, Columns = g.Select(Column).ToList() }).ToList(),
            Relations = (await ReadAsync(conn, ct, ForeignKeySql, ("s", schema))).Select(r => ForeignKey(schema, r)).ToList(),
        };
        foreach (var fk in diagram.Relations)
        {
            var col = diagram.Tables.FirstOrDefault(t => t.Name == fk.FromTable)?.Columns.FirstOrDefault(c => c.Name == fk.FromColumn);
            if (col != null) col.IsForeignKey = true;
        }
        return diagram;
    }

    public async Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        await using var conn = await OpenAsync(profile, ct);
        var rows = await ReadAsync(conn, ct, $"""
            SELECT c.owner, c.table_name, c.column_name, CASE WHEN v.view_name IS NULL THEN 'table' ELSE 'view' END
            FROM all_tab_columns c
            LEFT JOIN all_views v ON v.owner = c.owner AND v.view_name = c.table_name
            WHERE c.owner IN ({UserSchemas}) AND c.table_name NOT LIKE 'BIN$%'
            ORDER BY c.owner, c.table_name, c.column_id
            FETCH FIRST 20000 ROWS ONLY
            """);
        return rows.GroupBy(r => (Text(r[0]), Text(r[1])))
            .Select(g => new CompletionItem { Schema = g.Key.Item1, Table = g.Key.Item2, Kind = Text(g.First()[3]), Columns = g.Select(r => Text(r[2])).ToList() })
            .ToList();
    }

    private static readonly Regex PlSql = new(@"^\s*(?:(?:--[^\n]*\n|/\*[\s\S]*?\*/)\s*)*(BEGIN|DECLARE|CREATE\s+(OR\s+REPLACE\s+)?((NON)?EDITIONABLE\s+)?(FUNCTION|PROCEDURE|TRIGGER|PACKAGE|TYPE))\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    /// <summary>Oracle tek komutta sondaki ';' kabul etmez; PL/SQL bloğunda ise gerekir.</summary>
    private static string Prepare(string sql)
    {
        var text = Regex.Replace(sql.Replace("\r\n", "\n").TrimEnd(), @"\n\s*/\s*$", "");
        return PlSql.IsMatch(text) ? text : text.TrimEnd().TrimEnd(';');
    }

    private static object? Value(OracleDataReader reader, int i)
    {
        if (reader.IsDBNull(i)) return null;
        try
        {
            return ReaderHelper.NormalizeValue(reader.GetValue(i));
        }
        catch (OverflowException)
        {
            return reader.GetOracleValue(i).ToString(); // .NET decimal'e sığmayan NUMBER
        }
    }

    private static async Task<(List<ResultColumn>, List<object?[]>, bool)> ResultAsync(OracleDataReader reader, int maxRows, CancellationToken ct)
    {
        var columns = Enumerable.Range(0, reader.FieldCount).Select(i =>
        {
            var type = reader.GetDataTypeName(i);
            return new ResultColumn
            {
                Name = reader.GetName(i),
                DataType = type,
                IsNumeric = type is "Decimal" or "Int16" or "Int32" or "Int64" or "Single" or "Double" or "BinaryFloat" or "BinaryDouble",
                IsDate = type is "Date" or "TimeStamp" or "TimeStampTZ" or "TimeStampLTZ",
                IsBinary = type is "Blob" or "Raw" or "LongRaw",
            };
        }).ToList();
        var rows = new List<object?[]>();
        var truncated = false;
        while (await reader.ReadAsync(ct))
        {
            if (maxRows > 0 && rows.Count >= maxRows) { truncated = true; break; }
            var row = new object?[columns.Count];
            for (var i = 0; i < row.Length; i++) row[i] = Value(reader, i);
            rows.Add(row);
        }
        return (columns, rows, truncated);
    }

    public async Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var result = new QueryResult { RequestId = requestId, StatementType = ReaderHelper.DetectStatementType(sql) };
        try
        {
            await using var lease = await QuerySessions.LeaseAsync(async () => await OpenAsync(profile, ct), ct);
            var conn = (OracleConnection)lease.Connection;
            if (lease.Renewed) result.Messages.Add(Msg.T("Bağlantı yenilendi: açık işlem kayboldu.", "Connection renewed: the open transaction was lost."));
            var text = Prepare(sql);
            // ODP.NET her komutu kendiliğinden onaylar; oturumda işlem açıkça başlatılır
            if (lease.Persistent)
            {
                var plain = Regex.Replace(sql, @"--[^\n]*|/\*[\s\S]*?\*/", " ").Trim().TrimEnd(';').Trim();
                var begin = Regex.IsMatch(plain, @"^(BEGIN\s+(TRANSACTION|WORK)|START\s+TRANSACTION|SET\s+TRANSACTION\b[\s\S]*)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
                var end = Regex.Match(plain, @"^(COMMIT|ROLLBACK)(\s+WORK)?$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
                if (begin || (end.Success && lease.Transaction != null))
                {
                    if (begin) lease.Transaction ??= conn.BeginTransaction();
                    else
                    {
                        if (end.Groups[1].Value.Equals("COMMIT", StringComparison.OrdinalIgnoreCase)) lease.Transaction!.Commit();
                        else lease.Transaction!.Rollback();
                        lease.Transaction.Dispose();
                        lease.Transaction = null;
                    }
                    result.ElapsedMs = sw.ElapsedMilliseconds;
                    result.Messages.Add(begin ? Msg.T("İşlem başladı", "Transaction started") : Msg.T("İşlem bitti", "Transaction ended"));
                    return result;
                }
            }
            await using var cmd = Command(conn, text);
            cmd.BindByName = false;
            using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });
            var block = PlSql.IsMatch(text);
            if (block) await RunAsync(conn, ct, "BEGIN DBMS_OUTPUT.ENABLE(NULL); END;");
            await using (var reader = (OracleDataReader)await cmd.ExecuteReaderAsync(ct))
            {
                if (reader.FieldCount > 0)
                {
                    (result.Columns, result.Rows, result.Truncated) = await ResultAsync(reader, maxRows, ct);
                    result.RowCount = result.Rows.Count;
                }
                else result.AffectedRows = reader.RecordsAffected;
            }

            for (var n = 0; block && n < 1000; n++)
            {
                await using var next = Command(conn, "BEGIN DBMS_OUTPUT.GET_LINE(:line, :status); END;");
                var line = new OracleParameter("line", OracleDbType.Varchar2, 32767, null, System.Data.ParameterDirection.Output);
                var status = new OracleParameter("status", OracleDbType.Int32, System.Data.ParameterDirection.Output);
                next.Parameters.Add(line);
                next.Parameters.Add(status);
                await next.ExecuteNonQueryAsync(ct);
                if (status.Value?.ToString() != "0") break;
                result.Messages.Add(line.Value is Oracle.ManagedDataAccess.Types.INullable { IsNull: true } ? "" : line.Value?.ToString() ?? "");
            }

            // Derleme hatası komutu başarısız saymaz; ayrıca sorulur
            var created = Regex.Match(text, @"CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(FUNCTION|PROCEDURE|TRIGGER|PACKAGE\s+BODY|PACKAGE|TYPE)\s+(?:""?([\w$#]+)""?\.)?""?([\w$#]+)""?", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (created.Success && PlSql.IsMatch(text))
            {
                var errors = await ReadAsync(conn, ct, "SELECT line, position, text FROM all_errors WHERE owner = NVL(:o, USER) AND name = :n AND attribute = 'ERROR' ORDER BY sequence",
                    ("o", created.Groups[2].Success ? created.Groups[2].Value.ToUpperInvariant() : null), ("n", created.Groups[3].Value.ToUpperInvariant()));
                if (errors.Count > 0)
                    throw new InvalidOperationException(Msg.T("Derleme hatası:\n", "Compilation error:\n") + string.Join("\n", errors.Select(e => Msg.T($"satır {e[0]}, sütun {e[1]}: {e[2]}", $"line {e[0]}, column {e[1]}: {e[2]}"))));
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
            return new QueryResult { RequestId = requestId, Ok = false, Cancelled = cancelled, ElapsedMs = sw.ElapsedMilliseconds, Error = cancelled ? Msg.T("Sorgu iptal edildi.", "Query cancelled.") : ex.Message };
        }
    }

    public async Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var reqId = request.RequestId ?? Guid.NewGuid().ToString("N");
        var pageSize = Math.Clamp(request.PageSize, 10, 10000);
        var offset = (long)(Math.Max(1, request.Page) - 1) * pageSize;
        var table = $"{Quote(request.Schema)}.{Quote(request.Table)}";
        var where = string.IsNullOrWhiteSpace(request.Filter) ? "" : $" WHERE {request.Filter}";
        static string Dir(string? d) => string.Equals(d, "DESC", StringComparison.OrdinalIgnoreCase) ? "DESC" : "ASC";
        var sorts = request.Sorts is { Count: > 0 }
            ? request.Sorts.Where(s => !string.IsNullOrWhiteSpace(s.Column)).Select(s => $"{Quote(s.Column)} {Dir(s.Dir)}").ToList()
            : !string.IsNullOrWhiteSpace(request.OrderBy) ? [$"{Quote(request.OrderBy)} {Dir(request.OrderDir)}"] : [];
        var order = sorts.Count > 0 ? $" ORDER BY {string.Join(", ", sorts)}" : "";

        try
        {
            await using var conn = await OpenAsync(profile, ct);
            var result = new QueryResult { RequestId = reqId, StatementType = "SELECT" };
            await using (var cmd = Command(conn, $"SELECT * FROM {table}{where}{order} OFFSET {offset} ROWS FETCH NEXT {pageSize} ROWS ONLY"))
            {
                using var reg = ct.Register(() => { try { cmd.Cancel(); } catch { } });
                await using var reader = (OracleDataReader)await cmd.ExecuteReaderAsync(ct);
                (result.Columns, result.Rows, result.Truncated) = await ResultAsync(reader, pageSize, ct);
            }
            result.RowCount = result.Rows.Count;
            result.TotalCount = Number((await ReadAsync(conn, ct, $"SELECT COUNT(*) FROM {table}{where}"))[0][0]);
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new QueryResult { RequestId = reqId, Ok = false, Cancelled = ct.IsCancellationRequested, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    /// <summary>Ekrandan gelen metin, sütun tipine göre bağlanır (tarih biçimi sunucu ayarına kalmasın).</summary>
    private static object Param(object? value, string type)
    {
        var v = ReaderHelper.UnwrapJsonValue(value);
        if (v is null or DBNull) return DBNull.Value;
        if (v is bool b) return b ? 1 : 0;
        if (v is string s && (type.StartsWith("DATE") || type.StartsWith("TIMESTAMP")))
            return DateTime.Parse(s, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);
        if (v is string n && type is "NUMBER" or "FLOAT" or "BINARY_FLOAT" or "BINARY_DOUBLE")
            return decimal.Parse(n, NumberStyles.Float, CultureInfo.InvariantCulture);
        if (v is string hex && type is "RAW" or "BLOB" && hex.StartsWith("0x"))
            return Convert.FromHexString(hex[2..]);
        return v;
    }

    private static string Literal(object value) => value switch
    {
        DBNull => "NULL",
        DateTime d => $"TIMESTAMP '{d:yyyy-MM-dd HH:mm:ss.fff}'",
        byte[] bytes => $"HEXTORAW('{Convert.ToHexString(bytes)}')",
        int or long or decimal or double => Convert.ToString(value, CultureInfo.InvariantCulture)!,
        _ => $"'{value.ToString()!.Replace("'", "''")}'",
    };

    public async Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var table = $"{Quote(request.Schema)}.{Quote(request.Table)}";
        var preview = new StringBuilder();
        try
        {
            await using var conn = await OpenAsync(profile, ct);
            var rows = await ReadAsync(conn, ct, ColumnSql + " AND c.table_name = :t ORDER BY c.column_id", ("s", request.Schema), ("t", request.Table));
            var types = rows.ToDictionary(r => Text(r[1]), r => Text(r[2]));
            var hasKey = rows.Any(r => Number(r[10]) > 0);
            var commands = new List<(char Kind, string Sql, List<object> Args)>();

            void Add(char kind, Func<Func<string, object?, string>, string> build)
            {
                var args = new List<object>();
                var sql = build((column, value) =>
                {
                    args.Add(Param(value, types.GetValueOrDefault(column, "")));
                    return $":p{args.Count - 1}";
                });
                commands.Add((kind, sql, args));
                preview.AppendLine(build((column, value) => Literal(Param(value, types.GetValueOrDefault(column, "")))) + ";");
            }

            string Where(Dictionary<string, object?> keys, Func<string, object?, string> value)
            {
                // LOB sütunları eşitlikle karşılaştırılamaz
                var match = string.Join(" AND ", keys.Where(kv => !types.GetValueOrDefault(kv.Key, "").Contains("LOB")).Select(kv => ReaderHelper.UnwrapJsonValue(kv.Value) is null or DBNull
                    ? $"{Quote(kv.Key)} IS NULL"
                    : $"{Quote(kv.Key)} = {value(kv.Key, kv.Value)}").ToList());
                // anahtarsız tabloda aynı satırdan birkaç tane olabilir: yalnızca biri etkilensin
                return hasKey ? match : $"{match} AND ROWNUM = 1";
            }

            foreach (var ins in request.Inserts)
                Add('i', v => ins.Count == 0
                    ? $"INSERT INTO {table} ({Quote(Text(rows[^1][1]))}) VALUES (DEFAULT)"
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

            await using var tx = conn.BeginTransaction();
            var result = new DataChangesResult { Ok = true, PreviewSql = preview.ToString() };
            foreach (var (kind, sql, args) in commands)
            {
                await using var cmd = Command(conn, sql, args.Select((a, i) => ($"p{i}", (object?)a)).ToArray());
                cmd.Transaction = tx;
                var affected = await cmd.ExecuteNonQueryAsync(ct);
                if (kind != 'i') RowMatch.RequireRow(affected);
                if (kind == 'i') result.Inserted += affected;
                else if (kind == 'u') result.Updated += affected;
                else result.Deleted += affected;
            }
            tx.Commit();
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            return new DataChangesResult { Ok = false, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message, PreviewSql = preview.ToString() };
        }
    }
}
