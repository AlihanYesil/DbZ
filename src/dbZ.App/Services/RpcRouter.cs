using System.Collections.Concurrent;
using System.Text.Json;
using dbZ.Database;
using dbZ.Models;

namespace dbZ.Services;

public sealed class RpcRouter
{
    private readonly ConnectionStore _store = new();
    private readonly SshTunnels _tunnels = new();
    private readonly JobStore _jobs = new();
    private readonly PostgresProvider _pg = new();
    private readonly SqlServerProvider _mssql = new();
    private readonly MySqlProvider _mysql = new();
    private readonly RedisProvider _redis = new();
    private readonly SqliteProvider _sqlite = new();
    private readonly OracleProvider _oracle = new();
    private readonly MongoProvider _mongo = new();
    private readonly DebugService _debug = new();
    private readonly Updater _updater = new();
    private readonly Action<string>? _installUpdate;
    private readonly Func<Task<string?>> _pickFileAsync;
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _inflight = new();
    private readonly Action<bool, string?> _onThemeChanged;
    private readonly Func<string, string, string, Task<bool>> _saveFileAsync;

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    public RpcRouter(Action<bool, string?> onThemeChanged, Func<string, string, string, Task<bool>> saveFileAsync, Func<Task<string?>> pickFileAsync, Action<string>? installUpdate = null)
    {
        _installUpdate = installUpdate;
        _pickFileAsync = pickFileAsync;
        _onThemeChanged = onThemeChanged;
        _saveFileAsync = saveFileAsync;
    }

    private IDatabaseProvider GetProvider(string engine) => engine switch
    {
        "mssql" => _mssql,
        "mysql" => _mysql,
        "sqlite" => _sqlite,
        "oracle" => _oracle,
        "mongodb" => _mongo,
        _ => _pg,
    };

    private async Task<ConnectionProfile> RequireConnectionAsync(string connectionId)
    {
        var profile = _store.GetByIdWithPassword(connectionId)
            ?? throw new InvalidOperationException(Msg.T("Bağlantı bulunamadı. Lütfen bağlantıyı kontrol edin.", "Connection not found. Please check the connection."));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        return await _tunnels.ApplyAsync(profile, key => _store.SetSshHostKey(connectionId, key), cts.Token);
    }

    public async Task<object?> DispatchAsync(string method, JsonElement? parameters)
    {
        var p = parameters ?? default;

        switch (method)
        {
            case "app.info":
                return new
                {
                    name = "dbZ",
                    version = Updater.Current.ToString(),
                    runtime = Environment.Version.ToString(),
                    os = Environment.OSVersion.VersionString,
                };

            case "update.check":
                return await _updater.CheckAsync();

            case "update.install":
            {
                var installer = await _updater.DownloadAsync();
                _installUpdate?.Invoke(installer);
                return new { ok = true };
            }

            case "update.openPage":
                Updater.OpenReleasesPage();
                return new { ok = true };

            case "app.setTheme":
            {
                var dark = GetString(p, "theme") != "light";
                _onThemeChanged(dark, GetString(p, "caption"));
                return new { ok = true };
            }

            case "app.setLanguage":
            {
                Msg.SetLanguage(GetString(p, "language"));
                return new { ok = true };
            }

            case "file.save":
            {
                var filename = GetString(p, "filename") ?? "export.csv";
                var content = GetString(p, "content") ?? "";
                var filter = GetString(p, "filter") ?? Msg.T("Tüm Dosyalar (*.*)|*.*", "All Files (*.*)|*.*");
                var saved = await _saveFileAsync(filename, content, filter);
                return new { ok = saved };
            }

            case "file.pick":
                return new { path = await _pickFileAsync() };

            case "debug.prepare":
            {
                var profile = await RequireConnectionAsync(RequireString(p, "connectionId"));
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
                return new { call = await _debug.PrepareCallAsync(profile, RequireString(p, "database"), RequireString(p, "schema"), RequireString(p, "name"), cts.Token) };
            }

            case "debug.start":
            {
                var profile = await RequireConnectionAsync(RequireString(p, "connectionId"));
                return await _debug.StartAsync(RequireString(p, "debugId"), profile, RequireString(p, "database"), RequireString(p, "schema"), RequireString(p, "name"), RequireString(p, "call"));
            }

            case "debug.step":
                return await _debug.StepAsync(RequireString(p, "debugId"), RequireString(p, "action"));

            case "debug.breakpoint":
                return await _debug.BreakpointAsync(RequireString(p, "debugId"), p.GetProperty("line").GetInt32(), p.GetProperty("on").GetBoolean());

            case "debug.stop":
                await _debug.StopAsync(RequireString(p, "debugId"));
                return new { ok = true };

            case "connections.list":
                return _store.GetPublicList();

            case "connections.save":
            {
                var profile = p.Deserialize<ConnectionProfile>(JsonOpts)
                    ?? throw new ArgumentException(Msg.T("Geçersiz bağlantı bilgisi.", "Invalid connection data."));
                _tunnels.Close(profile.Id);
                return _store.Upsert(profile);
            }

            case "connections.duplicate":
                return _store.Duplicate(RequireString(p, "id"));

            case "connections.disconnect":
                // Havuzda bekleyen boş bağlantılar kapatılır; kullanılmakta olanlar etkilenmez
                await QuerySessions.CloseConnectionAsync(GetString(p, "id") ?? "");
                _tunnels.Close(GetString(p, "id") ?? "");
                Microsoft.Data.SqlClient.SqlConnection.ClearAllPools();
                Npgsql.NpgsqlConnection.ClearAllPools();
                Oracle.ManagedDataAccess.Client.OracleConnection.ClearAllPools();
                await MySqlConnector.MySqlConnection.ClearAllPoolsAsync();
                return new { ok = true };

            case "connections.delete":
            {
                var id = RequireString(p, "id");
                await QuerySessions.CloseConnectionAsync(id);
                _tunnels.Close(id);
                return new { ok = _store.Delete(id) };
            }

            case "connections.test":
            {
                var profile = p.Deserialize<ConnectionProfile>(JsonOpts)
                    ?? throw new ArgumentException(Msg.T("Geçersiz bağlantı bilgisi.", "Invalid connection data."));
                profile = _store.ResolveWithPassword(profile);
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                // deneme tüneli açık kalan asıl tünele dokunmasın
                profile.Id = "";
                try
                {
                    profile = await _tunnels.ApplyAsync(profile, null, cts.Token);
                    if (profile.Engine == "redis") return await _redis.TestAsync(profile);
                    return await GetProvider(profile.Engine).TestConnectionAsync(profile, cts.Token);
                }
                catch (InvalidOperationException ex) when (profile.UseSsh)
                {
                    return new ConnectionTestResult { Ok = false, Error = ex.Message };
                }
                finally
                {
                    _tunnels.Close("test");
                }
            }

            case "connections.connect":
            {
                var id = RequireString(p, "connectionId");
                ConnectionProfile conn;
                try
                {
                    conn = await RequireConnectionAsync(id);
                }
                catch (InvalidOperationException ex)
                {
                    return new ConnectionTestResult { Ok = false, Error = ex.Message };
                }
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                var test = conn.Engine == "redis"
                    ? await _redis.TestAsync(conn)
                    : await GetProvider(conn.Engine).TestConnectionAsync(conn, cts.Token);
                if (test.Ok) _store.TouchLastConnected(id);
                return test;
            }

            case "schema.databases":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
                if (conn.Engine == "redis") return await _redis.ListDatabasesAsync(conn);
                return await GetProvider(conn.Engine).ListDatabasesAsync(conn, cts.Token);
            }

            case "schema.schemas":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
                return await GetProvider(conn.Engine).ListSchemasAsync(conn, db, cts.Token);
            }

            case "schema.objects":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                var schema = RequireString(p, "schema");
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
                return await GetProvider(conn.Engine).ListObjectsAsync(conn, db, schema, cts.Token);
            }

            case "schema.tableStructure":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                var schema = RequireString(p, "schema");
                var table = RequireString(p, "table");
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
                return await GetProvider(conn.Engine).GetTableStructureAsync(conn, db, schema, table, cts.Token);
            }

            case "schema.diagram":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                var schema = RequireString(p, "schema");
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
                return await GetProvider(conn.Engine).GetSchemaDiagramAsync(conn, db, schema, cts.Token);
            }

            case "schema.completions":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
                return await GetProvider(conn.Engine).GetCompletionsAsync(conn, db, cts.Token);
            }

            case "query.execute":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = GetString(p, "database") ?? conn.Database;
                var sql = RequireString(p, "sql");
                var maxRows = GetInt(p, "maxRows") ?? 1000;
                var reqId = GetString(p, "requestId") ?? Guid.NewGuid().ToString("N");

                using var cts = new CancellationTokenSource();
                _inflight[reqId] = cts;
                // sorgu sekmesi kendi bağlantısını kullanır; diğer çağrılarda oturum yoktur
                QuerySessions.Use(GetString(p, "sessionId"), conn.Id, db);
                ReaderHelper.FullValues.Value = p.TryGetProperty("fullValues", out var whole) && whole.ValueKind == JsonValueKind.True;
                try
                {
                    var res = await GetProvider(conn.Engine).ExecuteQueryAsync(conn, db, sql, maxRows, reqId, cts.Token);
                    // Arayüzün kendi sorguları (ör. kullanıcı şifresi içerenler) geçmişe yazılmaz
                    if (!(p.TryGetProperty("noHistory", out var quiet) && quiet.ValueKind == JsonValueKind.True))
                    _store.AddHistory(new HistoryEntry
                    {
                        ConnectionId = conn.Id,
                        ConnectionName = conn.Name,
                        Engine = conn.Engine,
                        Database = db,
                        Sql = sql.Length > 4000 ? sql[..4000] : sql,
                        Ok = res.Ok,
                        RowCount = res.RowCount,
                        ElapsedMs = res.ElapsedMs,
                        Error = res.Error,
                    });
                    return res;
                }
                finally
                {
                    _inflight.TryRemove(reqId, out _);
                }
            }

            case "session.close":
                await QuerySessions.CloseAsync(RequireString(p, "sessionId"));
                return new { ok = true };

            case "query.plan":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                if (GetProvider(conn.Engine) is not SqlServerProvider mssql)
                    throw new ArgumentException(Msg.T("Bu plan komutu yalnızca SQL Server içindir.", "This plan command is only for SQL Server."));
                var db = GetString(p, "database") ?? conn.Database;
                var sql = RequireString(p, "sql");
                var reqId = GetString(p, "requestId") ?? Guid.NewGuid().ToString("N");

                using var cts = new CancellationTokenSource();
                _inflight[reqId] = cts;
                try
                {
                    return await mssql.ExplainAsync(conn, db, sql, reqId, cts.Token);
                }
                finally
                {
                    _inflight.TryRemove(reqId, out _);
                }
            }

            case "query.cancel":
            {
                var reqId = RequireString(p, "requestId");
                if (_inflight.TryGetValue(reqId, out var cts))
                {
                    try { cts.Cancel(); } catch { }
                    return new { ok = true };
                }
                return new { ok = false };
            }

            case "table.data":
            {
                var req = p.Deserialize<TableDataRequest>(JsonOpts)
                    ?? throw new ArgumentException(Msg.T("Geçersiz tablo isteği.", "Invalid table request."));
                var conn = await RequireConnectionAsync(req.ConnectionId);
                if (string.IsNullOrWhiteSpace(req.Database)) req.Database = conn.Database;
                var reqId = req.RequestId ?? Guid.NewGuid().ToString("N");
                req.RequestId = reqId;
                using var cts = new CancellationTokenSource();
                _inflight[reqId] = cts;
                try
                {
                    return await GetProvider(conn.Engine).GetTableDataAsync(conn, req, cts.Token);
                }
                finally
                {
                    _inflight.TryRemove(reqId, out _);
                }
            }

            case "table.applyChanges":
            {
                var req = p.Deserialize<DataChangesRequest>(JsonOpts)
                    ?? throw new ArgumentException(Msg.T("Geçersiz değişiklik paketi.", "Invalid change set."));
                var previewOnly = GetBool(p, "previewOnly") ?? false;
                var conn = await RequireConnectionAsync(req.ConnectionId);
                if (string.IsNullOrWhiteSpace(req.Database)) req.Database = conn.Database;
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(60));
                return await GetProvider(conn.Engine).ApplyChangesAsync(conn, req, previewOnly, cts.Token);
            }

            case "redis.scan":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                return await _redis.ScanAsync(conn, RequireString(p, "database"), GetString(p, "pattern") ?? "*",
                    GetString(p, "cursor") ?? "0", Math.Clamp(GetInt(p, "limit") ?? 2000, 100, 20000));
            }

            case "redis.get":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var key = p.GetProperty("key").Deserialize<RedisBlob>(JsonOpts)!;
                return await _redis.GetAsync(conn, RequireString(p, "database"), key, GetString(p, "cursor") ?? "0");
            }

            case "redis.write":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var write = p.Deserialize<RedisWriteRequest>(JsonOpts) ?? throw new ArgumentException(Msg.T("Geçersiz istek.", "Invalid request."));
                await _redis.WriteAsync(conn, RequireString(p, "database"), write);
                return new { ok = true };
            }

            case "redis.command":
            {
                var conn = await RequireConnectionAsync(RequireString(p, "connectionId"));
                var db = RequireString(p, "database");
                var line = RequireString(p, "command");
                var res = await _redis.CommandAsync(conn, db, line);
                _store.AddHistory(new HistoryEntry
                {
                    ConnectionId = conn.Id,
                    ConnectionName = conn.Name,
                    Engine = conn.Engine,
                    Database = db,
                    Sql = line.Length > 4000 ? line[..4000] : line,
                    Ok = res.Ok,
                    ElapsedMs = res.ElapsedMs,
                    Error = res.Ok ? null : res.Output,
                });
                return res;
            }

            case "jobs.list":
                return _jobs.List();

            case "jobs.save":
            {
                var job = p.Deserialize<Job>(JsonOpts) ?? throw new ArgumentException(Msg.T("Geçersiz iş.", "Invalid job."));
                return await _jobs.SaveAsync(job);
            }

            case "jobs.delete":
                await _jobs.DeleteAsync(RequireString(p, "id"));
                return new { ok = true };

            case "jobs.run":
                return new { message = await RunJobAsync(RequireString(p, "id")) };

            case "history.list":
                return _store.GetHistory();

            case "history.clear":
                _store.ClearHistory();
                return new { ok = true };

            case "saved.list":
                return _store.GetSavedQueries();

            case "saved.save":
            {
                var q = p.Deserialize<SavedQuery>(JsonOpts)
                    ?? throw new ArgumentException(Msg.T("Geçersiz kayıtlı sorgu.", "Invalid saved query."));
                return _store.UpsertSavedQuery(q);
            }

            case "saved.delete":
            {
                var id = RequireString(p, "id");
                return new { ok = _store.DeleteSavedQuery(id) };
            }

            default:
                throw new NotSupportedException($"Bilinmeyen komut: {method}");
        }
    }

    /// <summary>Hem arayüzden hem "dbZ.exe --job id" ile çağrılır.</summary>
    public async Task<string> RunJobAsync(string id)
    {
        var job = _jobs.List().FirstOrDefault(j => j.Id == id) ?? throw new InvalidOperationException(Msg.T("İş bulunamadı.", "Job not found."));
        var conn = await RequireConnectionAsync(job.ConnectionId);
        return await JobStore.RunAsync(job, conn, GetProvider(conn.Engine));
    }

    private static string? GetString(JsonElement el, string name) =>
        el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var prop) && prop.ValueKind == JsonValueKind.String
            ? prop.GetString()
            : null;

    private static string RequireString(JsonElement el, string name) =>
        GetString(el, name) ?? throw new ArgumentException($"Eksik parametre: {name}");

    private static int? GetInt(JsonElement el, string name) =>
        el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var prop) && prop.TryGetInt32(out var v)
            ? v
            : null;

    private static bool? GetBool(JsonElement el, string name) =>
        el.ValueKind == JsonValueKind.Object && el.TryGetProperty(name, out var prop) &&
        (prop.ValueKind == JsonValueKind.True || prop.ValueKind == JsonValueKind.False)
            ? prop.GetBoolean()
            : null;
}
