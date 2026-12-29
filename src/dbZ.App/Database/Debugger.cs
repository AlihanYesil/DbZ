using System.Collections.Concurrent;
using System.Data;
using System.Globalization;
using System.Text;
using dbZ.Models;
using Npgsql;
using Oracle.ManagedDataAccess.Client;
using Oracle.ManagedDataAccess.Types;

namespace dbZ.Database;

public sealed record DebugVariable(string Name, string Kind, string? Value);

public sealed record DebugFrame(int Level, string Name, int Line);

public sealed class DebugState
{
    public string DebugId { get; set; } = "";
    public bool Done { get; set; }
    public string? Error { get; set; }
    public string? Output { get; set; }
    public string Routine { get; set; } = "";
    public int Line { get; set; }
    public string Source { get; set; } = "";
    public List<DebugVariable> Variables { get; set; } = new();
    public List<DebugFrame> Stack { get; set; } = new();
    public List<int> Breakpoints { get; set; } = new();
}

/// <summary>
/// Adım adım hata ayıklama. Fonksiyonu çalıştıran "hedef" oturum ile onu yöneten
/// "ayıklayıcı" oturum ayrıdır. PostgreSQL: pldebugger eklentisi. Oracle: DBMS_DEBUG.
/// </summary>
public sealed class DebugService
{
    private readonly ConcurrentDictionary<string, Session> _sessions = new();

    public async Task<string> PrepareCallAsync(ConnectionProfile p, string database, string schema, string name, CancellationToken ct)
    {
        if (p.Engine == "postgres") return await PgSession.PrepareAsync(p, database, schema, name, ct);
        if (p.Engine == "oracle") return await OraSession.PrepareAsync(p, schema, name, ct);
        throw new InvalidOperationException(Msg.T("Adım adım hata ayıklama yalnızca PostgreSQL ve Oracle'da yapılabilir.", "Step-by-step debugging is only available for PostgreSQL and Oracle."));
    }

    public async Task<DebugState> StartAsync(string id, ConnectionProfile p, string database, string schema, string name, string call)
    {
        Session session = p.Engine switch
        {
            "postgres" => new PgSession(p, database, schema, name),
            "oracle" => new OraSession(p, schema, name),
            _ => throw new InvalidOperationException(Msg.T("Adım adım hata ayıklama yalnızca PostgreSQL ve Oracle'da yapılabilir.", "Step-by-step debugging is only available for PostgreSQL and Oracle.")),
        };
        _sessions[id] = session;
        return await RunAsync(id, session, ct => session.StartAsync(call, ct));
    }

    public Task<DebugState> StepAsync(string id, string action)
    {
        var session = Require(id);
        return RunAsync(id, session, ct => session.StepAsync(action, ct));
    }

    public Task<DebugState> BreakpointAsync(string id, int line, bool on)
    {
        var session = Require(id);
        return RunAsync(id, session, async ct =>
        {
            await session.BreakpointAsync(line, on, ct);
            return await session.ReadStateAsync(ct);
        });
    }

    public async Task StopAsync(string id)
    {
        if (!_sessions.TryRemove(id, out var session)) return;
        session.Cancel.Cancel(); // süren bir adım varsa bırakır
        await session.Gate.WaitAsync();
        try { await session.StopAsync(); }
        finally { session.Gate.Release(); }
    }

    private Session Require(string id) =>
        _sessions.TryGetValue(id, out var s) ? s : throw new InvalidOperationException(Msg.T("Hata ayıklama oturumu kapanmış.", "The debug session has been closed."));

    private async Task<DebugState> RunAsync(string id, Session session, Func<CancellationToken, Task<DebugState>> work)
    {
        await session.Gate.WaitAsync();
        try
        {
            var state = await work(session.Cancel.Token);
            state.DebugId = id;
            if (state.Done)
            {
                _sessions.TryRemove(id, out _);
                await session.DisposeAsync();
            }
            return state;
        }
        catch (Exception ex)
        {
            _sessions.TryRemove(id, out _);
            await session.StopAsync();
            return new DebugState { DebugId = id, Done = true, Error = session.Cancel.IsCancellationRequested ? "Durduruldu." : ex.Message };
        }
        finally
        {
            session.Gate.Release();
        }
    }

    private abstract class Session : IAsyncDisposable
    {
        public readonly SemaphoreSlim Gate = new(1, 1);
        public readonly CancellationTokenSource Cancel = new();
        protected Task<string>? Target;

        public abstract Task<DebugState> StartAsync(string call, CancellationToken ct);
        public abstract Task<DebugState> StepAsync(string action, CancellationToken ct);
        public abstract Task BreakpointAsync(int line, bool on, CancellationToken ct);
        public abstract Task<DebugState> ReadStateAsync(CancellationToken ct);
        public abstract Task StopAsync();
        public abstract ValueTask DisposeAsync();

        /// <summary>Hedef bitti: sonucu ya da hatasını döndürür.</summary>
        protected async Task<DebugState> FinishedAsync()
        {
            try { return new DebugState { Done = true, Output = await Target! }; }
            catch (Exception ex) { return new DebugState { Done = true, Error = ex.Message }; }
        }
    }

    // ───────────────────────── PostgreSQL ─────────────────────────

    private sealed class PgSession(ConnectionProfile p, string database, string schema, string name) : Session
    {
        private NpgsqlConnection? _proxy;
        private NpgsqlConnection? _target;
        private readonly StringBuilder _notices = new();
        private int _session;
        private uint _func;

        private const string FindSql =
            """
            SELECT p.oid::bigint, p.prokind::text, pg_get_function_identity_arguments(p.oid), l.lanname::text
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
            WHERE n.nspname = $1 AND (p.proname = $2 OR p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = $2)
            ORDER BY p.oid LIMIT 1
            """;

        private static async Task<NpgsqlConnection> OpenAsync(ConnectionProfile p, string database, CancellationToken ct)
        {
            var builder = new NpgsqlConnectionStringBuilder(PostgresProvider.BuildConnectionString(p, database)) { Pooling = false, CommandTimeout = 0 };
            var conn = new NpgsqlConnection(builder.ConnectionString);
            try { await conn.OpenAsync(ct); return conn; }
            catch { await conn.DisposeAsync(); throw; }
        }

        private static async Task<List<object?[]>> QueryAsync(NpgsqlConnection conn, CancellationToken ct, string sql, params object[] args)
        {
            await using var cmd = new NpgsqlCommand(sql, conn);
            foreach (var a in args) cmd.Parameters.Add(new NpgsqlParameter { Value = a });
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

        private static async Task<(long Oid, string Kind, string Args, string Language)> FindAsync(NpgsqlConnection conn, string schema, string name, CancellationToken ct)
        {
            var rows = await QueryAsync(conn, ct, FindSql, schema, name);
            if (rows.Count == 0) throw new InvalidOperationException(Msg.T("Fonksiyon bulunamadı.", "Function not found."));
            return ((long)rows[0][0]!, (string)rows[0][1]!, (string)rows[0][2]!, (string)rows[0][3]!);
        }

        public static async Task<string> PrepareAsync(ConnectionProfile p, string database, string schema, string name, CancellationToken ct)
        {
            await using var conn = await OpenAsync(p, database, ct);
            var f = await FindAsync(conn, schema, name, ct);
            if (f.Language != "plpgsql") throw new InvalidOperationException(Msg.T($"Yalnızca PL/pgSQL fonksiyonları ayıklanabilir (bu: {f.Language}).", $"Only PL/pgSQL functions can be debugged (this one: {f.Language})."));
            var bare = name.Split('(')[0];
            var full = $"\"{schema.Replace("\"", "\"\"")}\".\"{bare.Replace("\"", "\"\"")}\"";
            var args = f.Args.Length == 0 ? "" : $"/* {f.Args.Replace("*/", "")} */";
            return f.Kind == "p" ? $"CALL {full}({args});" : $"SELECT * FROM {full}({args});";
        }

        public override async Task<DebugState> StartAsync(string call, CancellationToken ct)
        {
            _proxy = await OpenAsync(p, database, ct);
            var has = await QueryAsync(_proxy, ct, "SELECT 1 FROM pg_proc WHERE proname = 'pldbg_create_listener'");
            if (has.Count == 0)
                throw new InvalidOperationException(Msg.T("Sunucuda pldebugger yok. Gerekenler: pldebugger paketi, shared_preload_libraries = 'plugin_debugger' ve bu veritabanında CREATE EXTENSION pldbgapi;", "pldebugger is not on the server. Required: the pldebugger package, shared_preload_libraries = 'plugin_debugger' and CREATE EXTENSION pldbgapi; in this database"));
            var f = await FindAsync(_proxy, schema, name, ct);
            _func = (uint)f.Oid;
            _session = (int)(await QueryAsync(_proxy, ct, "SELECT pldbg_create_listener()"))[0][0]!;
            await QueryAsync(_proxy, ct, $"SELECT pldbg_set_global_breakpoint($1, {_func}::oid, -1, NULL)", _session);

            _target = await OpenAsync(p, database, ct);
            _target.Notice += (_, e) => _notices.AppendLine(e.Notice.MessageText);
            Target = RunTargetAsync(call, ct);

            using var waitCancel = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var wait = QueryAsync(_proxy, waitCancel.Token, "SELECT pldbg_wait_for_target($1)", _session);
            if (await Task.WhenAny(wait, Target) == Target)
            {
                waitCancel.Cancel();
                try { await wait; } catch { /* bekleme iptal edildi */ }
                var finished = await FinishedAsync();
                finished.Error ??= Msg.T("Çalıştırılan komut bu fonksiyonu çağırmadan bitti.", "The command finished without calling this function.");
                return finished;
            }
            await wait;
            await QueryAsync(_proxy, ct, "SELECT * FROM pldbg_wait_for_breakpoint($1)", _session);
            return await ReadStateAsync(ct);
        }

        private async Task<string> RunTargetAsync(string call, CancellationToken ct)
        {
            await using var cmd = new NpgsqlCommand(call, _target);
            await using var reader = await cmd.ExecuteReaderAsync(ct);
            var text = new StringBuilder();
            do
            {
                if (reader.FieldCount == 0) continue;
                text.AppendLine(string.Join(" | ", Enumerable.Range(0, reader.FieldCount).Select(reader.GetName)));
                var count = 0;
                while (await reader.ReadAsync(ct))
                    if (++count <= 50)
                        text.AppendLine(string.Join(" | ", Enumerable.Range(0, reader.FieldCount)
                            .Select(i => reader.IsDBNull(i) ? "NULL" : Convert.ToString(reader.GetValue(i), CultureInfo.InvariantCulture))));
                if (count > 50) text.AppendLine(Msg.T($"… toplam {count} satır", $"… {count} rows in total"));
            } while (await reader.NextResultAsync(ct));
            return (_notices.ToString() + text).TrimEnd();
        }

        public override async Task<DebugState> StepAsync(string action, CancellationToken ct)
        {
            var function = action switch { "into" => "pldbg_step_into", "over" => "pldbg_step_over", _ => "pldbg_continue" };
            using var stepCancel = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var step = QueryAsync(_proxy!, stepCancel.Token, $"SELECT * FROM {function}($1)", _session);
            // Fonksiyon bittiğinde adım komutu yanıt vermez; hedefin bitmesi beklenir
            if (await Task.WhenAny(step, Target!) == Target)
            {
                stepCancel.Cancel();
                try { await step; } catch { /* iptal */ }
                return await FinishedAsync();
            }
            await step;
            return await ReadStateAsync(ct);
        }

        public override async Task<DebugState> ReadStateAsync(CancellationToken ct)
        {
            var state = new DebugState();
            var stack = await QueryAsync(_proxy!, ct, "SELECT level, targetname, func::bigint, linenumber FROM pldbg_get_stack($1) ORDER BY level", _session);
            state.Stack = stack.Select(r => new DebugFrame((int)r[0]!, Text(r[1]), (int)r[3]!)).ToList();
            if (stack.Count == 0) return state;
            _func = (uint)(long)stack[0][2]!;
            state.Routine = Text(stack[0][1]);
            state.Line = (int)stack[0][3]!;
            state.Source = Text((await QueryAsync(_proxy!, ct, $"SELECT pldbg_get_source($1, {_func}::oid)", _session))[0][0]);
            var vars = await QueryAsync(_proxy!, ct, "SELECT name, varclass::text, value FROM pldbg_get_variables($1)", _session);
            state.Variables = vars.Select(r => new DebugVariable(Text(r[0]), Text(r[1]) == "A" ? Msg.T("parametre", "parameter") : Msg.T("değişken", "variable"), r[2] as string)).ToList();
            var points = await QueryAsync(_proxy!, ct, "SELECT func::bigint, linenumber FROM pldbg_get_breakpoints($1)", _session);
            state.Breakpoints = points.Where(r => (uint)(long)r[0]! == _func && (int)r[1]! > 0).Select(r => (int)r[1]!).ToList();
            return state;
        }

        private static string Text(object? v) => Convert.ToString(v, CultureInfo.InvariantCulture) ?? "";

        public override async Task BreakpointAsync(int line, bool on, CancellationToken ct)
        {
            var function = on ? "pldbg_set_breakpoint" : "pldbg_drop_breakpoint";
            await QueryAsync(_proxy!, ct, $"SELECT {function}($1, {_func}::oid, $2)", _session, line);
        }

        public override async Task StopAsync()
        {
            if (Target is { IsCompleted: false })
            {
                try
                {
                    using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    if (_proxy?.State == ConnectionState.Open) await QueryAsync(_proxy, limit.Token, "SELECT pldbg_abort_target($1)", _session);
                }
                catch { /* hedef duraklamış değilse aşağıda iptal edilir */ }
                if (await Task.WhenAny(Target, Task.Delay(3000)) != Target)
                {
                    try
                    {
                        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                        await using var killer = await OpenAsync(p, database, limit.Token);
                        await QueryAsync(killer, limit.Token, "SELECT pg_terminate_backend($1)", _target!.ProcessID);
                    }
                    catch { /* bağlantı zaten kopmuş */ }
                }
                try { await Target; } catch { /* iptal edilen komut */ }
            }
            await DisposeAsync();
        }

        public override async ValueTask DisposeAsync()
        {
            try { if (_proxy != null) await _proxy.DisposeAsync(); } catch { /* kopuk */ }
            try { if (_target != null) await _target.DisposeAsync(); } catch { /* kopuk */ }
        }
    }

    // ───────────────────────── Oracle ─────────────────────────

    private sealed class OraSession(ConnectionProfile p, string schema, string name) : Session
    {
        private OracleConnection? _debug;
        private OracleConnection? _target;
        private string _type = "";
        private string _routine = "";
        private int _line;
        private readonly Dictionary<int, int> _points = new(); // satır → kesme no
        private List<(string Name, string Kind)> _names = new();

        private const int ReasonExit = 25;

        private static async Task<OracleConnection> OpenAsync(ConnectionProfile p, CancellationToken ct)
        {
            var builder = new OracleConnectionStringBuilder(OracleProvider.ConnectionString(p)) { Pooling = false };
            var conn = new OracleConnection(builder.ConnectionString);
            try { await conn.OpenAsync(ct); return conn; }
            catch { await conn.DisposeAsync(); throw; }
        }

        private static OracleCommand Command(OracleConnection conn, string sql, params OracleParameter[] args)
        {
            var cmd = conn.CreateCommand();
            cmd.BindByName = true;
            cmd.CommandTimeout = 0;
            cmd.CommandText = sql;
            cmd.Parameters.AddRange(args);
            return cmd;
        }

        private static OracleParameter In(string name, object value) => new(name, value);
        private static OracleParameter OutInt(string name) => new(name, OracleDbType.Int32, ParameterDirection.Output);
        private static OracleParameter OutText(string name) => new(name, OracleDbType.Varchar2, 32767, null, ParameterDirection.Output);
        private static string? Value(OracleParameter o) => o.Value is null or DBNull || o.Value is INullable { IsNull: true } ? null : o.Value.ToString();
        private static int Int(OracleParameter o) => int.TryParse(Value(o), out var v) ? v : 0;

        private static async Task<List<object?[]>> QueryAsync(OracleConnection conn, CancellationToken ct, string sql, params OracleParameter[] args)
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

        private static async Task ExecAsync(OracleConnection conn, CancellationToken ct, string sql, params OracleParameter[] args)
        {
            await using var cmd = Command(conn, sql, args);
            await cmd.ExecuteNonQueryAsync(ct);
        }

        private static async Task<string> TypeAsync(OracleConnection conn, string schema, string name, CancellationToken ct)
        {
            var rows = await QueryAsync(conn, ct,
                "SELECT object_type FROM all_objects WHERE owner = :o AND object_name = :n AND object_type IN ('FUNCTION', 'PROCEDURE')",
                In("o", schema), In("n", name));
            return rows.Count > 0 ? (string)rows[0][0]! : throw new InvalidOperationException(Msg.T("Yalnızca bağımsız fonksiyon ve prosedürler ayıklanabilir.", "Only standalone functions and procedures can be debugged."));
        }

        public static async Task<string> PrepareAsync(ConnectionProfile p, string schema, string name, CancellationToken ct)
        {
            await using var conn = await OpenAsync(p, ct);
            var type = await TypeAsync(conn, schema, name, ct);
            var args = await QueryAsync(conn, ct,
                "SELECT argument_name, data_type FROM all_arguments WHERE owner = :o AND object_name = :n AND package_name IS NULL AND argument_name IS NOT NULL ORDER BY position",
                In("o", schema), In("n", name));
            var list = args.Count == 0 ? "" : "(/* " + string.Join(", ", args.Select(a => $"{a[0]} {a[1]}")) + " */)";
            var call = $"\"{schema}\".\"{name}\"{list}";
            return type == "FUNCTION" ? $"BEGIN\n  DBMS_OUTPUT.PUT_LINE({call});\nEND;" : $"BEGIN\n  {call};\nEND;";
        }

        public override async Task<DebugState> StartAsync(string call, CancellationToken ct)
        {
            _target = await OpenAsync(p, ct);
            _type = await TypeAsync(_target, schema, name, ct);
            // Satır bilgisi ve değişken adları için hata ayıklama kipinde yeniden derlenir
            await ExecAsync(_target, ct, $"ALTER {_type} \"{schema}\".\"{name}\" COMPILE DEBUG PLSCOPE_SETTINGS='IDENTIFIERS:ALL'");
            var errors = await QueryAsync(_target, ct, "SELECT line, text FROM all_errors WHERE owner = :o AND name = :n AND attribute = 'ERROR'",
                In("o", schema), In("n", name));
            if (errors.Count > 0) throw new InvalidOperationException(Msg.T($"Derleme hatası (satır {errors[0][0]}): {errors[0][1]}", $"Compilation error (line {errors[0][0]}): {errors[0][1]}"));
            _names = (await QueryAsync(_target, ct,
                    "SELECT name, type FROM all_identifiers WHERE owner = :o AND object_name = :n AND usage = 'DECLARATION' AND type IN ('VARIABLE', 'CONSTANT', 'ITERATOR', 'FORMAL IN', 'FORMAL OUT', 'FORMAL IN OUT') ORDER BY line, col",
                    In("o", schema), In("n", name)))
                .Select(r => ((string)r[0]!, ((string)r[1]!).StartsWith("FORMAL", StringComparison.Ordinal) ? Msg.T("parametre", "parameter") : Msg.T("değişken", "variable")))
                .Distinct().ToList();

            await ExecAsync(_target, ct, "BEGIN DBMS_OUTPUT.ENABLE(NULL); END;");
            var sid = OutText("sid");
            await ExecAsync(_target, ct, "DECLARE t BINARY_INTEGER; BEGIN :sid := DBMS_DEBUG.INITIALIZE(); t := DBMS_DEBUG.SET_TIMEOUT(3600); DBMS_DEBUG.DEBUG_ON(); END;", sid);
            _debug = await OpenAsync(p, ct);
            await ExecAsync(_debug, ct, "BEGIN DBMS_DEBUG.ATTACH_SESSION(:sid); END;", In("sid", Value(sid)!));

            var text = call.Trim();
            if (text.EndsWith('/')) text = text[..^1].TrimEnd();
            if (!text.StartsWith("BEGIN", StringComparison.OrdinalIgnoreCase) && !text.StartsWith("DECLARE", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException(Msg.T("Çağrıyı PL/SQL bloğu olarak yazın: BEGIN ... END;", "Write the call as a PL/SQL block: BEGIN ... END;"));
            if (!text.EndsWith(';')) text += ";";
            Target = RunTargetAsync(text, ct);

            var info = await DebugCallAsync("DBMS_DEBUG.SYNCHRONIZE(ri, DBMS_DEBUG.info_getStackDepth + DBMS_DEBUG.info_getLineInfo)", ct);
            // Önce çağıran adsız blokta durur; hedef fonksiyona girene kadar ilerle
            for (var i = 0; info != null && i < 20; i++)
            {
                if (info.Value.Name == name) return await ReadStateAsync(ct);
                info = await ContinueAsync("into", ct);
            }
            if (info == null)
            {
                var finished = await FinishedAsync();
                finished.Error ??= Msg.T("Çalıştırılan komut bu fonksiyonu çağırmadan bitti.", "The command finished without calling this function.");
                return finished;
            }
            throw new InvalidOperationException(Msg.T("Fonksiyona ulaşılamadı.", "The function was not reached."));
        }

        // Her şey tek blokta: DEBUG_ON açıkken hedefe gönderilen her yeni blok yeniden duraklardı
        private Task<string> RunTargetAsync(string call, CancellationToken ct)
        {
            var output = OutText("dbz_out");
            var block = "DECLARE dbz_line VARCHAR2(32767); dbz_status INTEGER; dbz_text VARCHAR2(32767); BEGIN\n" + call +
                "\nLOOP DBMS_OUTPUT.GET_LINE(dbz_line, dbz_status); EXIT WHEN dbz_status <> 0; dbz_text := SUBSTR(dbz_text || dbz_line || CHR(10), 1, 32000); END LOOP; :dbz_out := dbz_text; END;";
            return Task.Run(async () =>
            {
                await ExecAsync(_target!, ct, block, output);
                return (Value(output) ?? "").TrimEnd();
            }, CancellationToken.None);
        }

        /// <returns>Duraklanan yer; hedef bittiyse null.</returns>
        private async Task<(string Name, int Line)?> DebugCallAsync(string expression, CancellationToken ct)
        {
            var ret = OutInt("ret");
            var line = OutInt("line");
            var unit = OutText("unit");
            var reason = OutInt("reason");
            await using var cmd = Command(_debug!,
                $"DECLARE ri DBMS_DEBUG.runtime_info; BEGIN :ret := {expression}; :line := ri.line#; :unit := ri.program.name; :reason := ri.reason; END;",
                ret, line, unit, reason);
            var work = Task.Run(() => cmd.ExecuteNonQuery(), CancellationToken.None);
            var first = await Task.WhenAny(work, Target!, Task.Delay(Timeout.Infinite, ct));
            // Hedef bittiyse ya da durdurulduysa yanıt gelmeyebilir; bekleyen çağrı kesilir
            if (first != work && await Task.WhenAny(work, Task.Delay(1500, CancellationToken.None)) != work)
            {
                cmd.Cancel();
                try { await work; } catch { /* iptal */ }
                ct.ThrowIfCancellationRequested();
                return null;
            }
            ct.ThrowIfCancellationRequested();
            await work;
            if (Int(ret) != 0)
            {
                if (await Task.WhenAny(Target!, Task.Delay(3000, ct)) == Target) return null;
                throw new InvalidOperationException(Msg.T($"Oracle ayıklayıcısı yanıt vermedi (kod {Int(ret)}). DEBUG CONNECT SESSION yetkisi gerekir.", $"The Oracle debugger did not respond (code {Int(ret)}). The DEBUG CONNECT SESSION privilege is required."));
            }
            if (Int(reason) == ReasonExit) return null;
            _routine = Value(unit) ?? "";
            _line = Int(line);
            return (_routine, _line);
        }

        private Task<(string Name, int Line)?> ContinueAsync(string action, CancellationToken ct)
        {
            var flags = action switch
            {
                "into" => "DBMS_DEBUG.break_any_call + DBMS_DEBUG.break_next_line",
                "over" => "DBMS_DEBUG.break_next_line",
                "abort" => "DBMS_DEBUG.abort_execution",
                _ => "0",
            };
            return DebugCallAsync($"DBMS_DEBUG.CONTINUE(ri, {flags}, DBMS_DEBUG.info_getStackDepth + DBMS_DEBUG.info_getLineInfo)", ct);
        }

        public override async Task<DebugState> StepAsync(string action, CancellationToken ct)
        {
            var info = await ContinueAsync(action, ct);
            // Fonksiyondan çıkınca adsız blokta durmanın anlamı yok; sonuna kadar devam et
            for (var i = 0; info != null && info.Value.Name.Length == 0 && i < 20; i++) info = await ContinueAsync("continue", ct);
            if (info != null && info.Value.Name.Length > 0) return await ReadStateAsync(ct);
            await ReleaseAsync(ct);
            return await FinishedAsync();
        }

        // Ayıklayıcı "çıkılıyor" dedikten sonra hedefin bitmesi için bir devam daha gerekir
        private async Task ReleaseAsync(CancellationToken ct)
        {
            for (var i = 0; i < 5 && await Task.WhenAny(Target!, Task.Delay(500, ct)) != Target; i++)
                await ContinueAsync("continue", ct);
        }

        public override async Task<DebugState> ReadStateAsync(CancellationToken ct)
        {
            var state = new DebugState { Routine = _routine, Line = _line, Stack = { new DebugFrame(0, _routine, _line) } };
            var source = await QueryAsync(_debug!, ct, "SELECT text FROM all_source WHERE owner = :o AND name = :n AND type IN ('FUNCTION', 'PROCEDURE') ORDER BY line",
                In("o", schema), In("n", _routine));
            state.Source = string.Concat(source.Select(r => r[0] as string ?? "")).TrimEnd();
            if (_routine != name) return state;
            foreach (var (variable, kind) in _names)
            {
                var ret = OutInt("ret");
                var value = OutText("val");
                await ExecAsync(_debug!, ct, "BEGIN :ret := DBMS_DEBUG.GET_VALUE(:v, 0, :val); END;", ret, In("v", variable), value);
                // 0 = değer okundu, 32 = NULL; diğerleri (kayıt, kapsam dışı) atlanır
                if (Int(ret) is 0 or 32) state.Variables.Add(new DebugVariable(variable, kind, Int(ret) == 32 ? null : Value(value)));
            }
            state.Breakpoints = _points.Keys.ToList();
            return state;
        }

        public override async Task BreakpointAsync(int line, bool on, CancellationToken ct)
        {
            if (on && !_points.ContainsKey(line))
            {
                var ret = OutInt("ret");
                var number = OutInt("bp");
                await ExecAsync(_debug!, ct,
                    "DECLARE pi DBMS_DEBUG.program_info; b BINARY_INTEGER; BEGIN pi.namespace := DBMS_DEBUG.namespace_pkgspec_or_toplevel; pi.name := :n; pi.owner := :o; pi.dblink := NULL; :ret := DBMS_DEBUG.SET_BREAKPOINT(pi, :line, b); :bp := b; END;",
                    In("n", name), In("o", schema), ret, In("line", line), number);
                if (Int(ret) == 0) _points[line] = Int(number);
            }
            else if (!on && _points.Remove(line, out var point))
            {
                await ExecAsync(_debug!, ct, "DECLARE r BINARY_INTEGER; BEGIN r := DBMS_DEBUG.DELETE_BREAKPOINT(:bp); END;", In("bp", point));
            }
        }

        public override async Task StopAsync()
        {
            if (Target is { IsCompleted: false } && _debug?.State == ConnectionState.Open)
            {
                try
                {
                    using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                    await ContinueAsync("abort", limit.Token);
                    await Task.WhenAny(Target, Task.Delay(3000));
                }
                catch { /* bağlantılar aşağıda kapatılır */ }
                try { if (!Target.IsCompleted) _target?.Close(); } catch { /* sürüyor olabilir */ }
            }
            if (Target != null) _ = Target.ContinueWith(t => t.Exception, TaskScheduler.Default);
            await DisposeAsync();
        }

        public override async ValueTask DisposeAsync()
        {
            try { if (_debug != null) await _debug.DisposeAsync(); } catch { /* kopuk */ }
            try { if (_target != null) await _target.DisposeAsync(); } catch { /* kopuk */ }
        }
    }
}
