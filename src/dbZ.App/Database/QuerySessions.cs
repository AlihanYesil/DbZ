using System.Collections.Concurrent;
using System.Data;
using System.Data.Common;

namespace dbZ.Database;

/// <summary>
/// Sorgu sekmesi başına kalıcı bağlantı: BEGIN / COMMIT / ROLLBACK, geçici tablolar ve SET ayarları
/// ayrı ayrı çalıştırılan komutlar arasında korunur. Oturum istemeyen çağrılar eskisi gibi
/// her seferinde bağlantı açıp kapatır.
/// </summary>
public static class QuerySessions
{
    private sealed class Session
    {
        public readonly SemaphoreSlim Gate = new(1, 1);
        public DbConnection? Connection;
        public DbTransaction? Transaction;
        public string Target = "";
        public string ConnectionId = "";
        public volatile bool Closed;

        public async ValueTask ResetAsync()
        {
            if (Transaction != null) { try { await Transaction.DisposeAsync(); } catch { } }
            if (Connection != null)
            {
                // havuza dönen bağlantının açık işlemi sunucuda sürer ve kilit tutar: bağlantı gerçekten kapatılır
                try { Discard(Connection); } catch { }
                try { await Connection.DisposeAsync(); } catch { }
            }
            Transaction = null;
            Connection = null;
        }
    }

    private static void Discard(DbConnection connection)
    {
        switch (connection)
        {
            case Npgsql.NpgsqlConnection pg: Npgsql.NpgsqlConnection.ClearPool(pg); break;
            case Microsoft.Data.SqlClient.SqlConnection ms: Microsoft.Data.SqlClient.SqlConnection.ClearPool(ms); break;
            case MySqlConnector.MySqlConnection my: MySqlConnector.MySqlConnection.ClearPool(my); break;
            case Microsoft.Data.Sqlite.SqliteConnection lite: Microsoft.Data.Sqlite.SqliteConnection.ClearPool(lite); break;
            case Oracle.ManagedDataAccess.Client.OracleConnection ora: Oracle.ManagedDataAccess.Client.OracleConnection.ClearPool(ora); break;
        }
    }

    private static readonly ConcurrentDictionary<string, Session> All = new();
    private static readonly AsyncLocal<(string Id, string ConnectionId, string Database)?> Current = new();

    /// <summary>Bu çağrı zincirinde açılan sorgu bağlantısı verilen oturuma ait olur.</summary>
    public static void Use(string? sessionId, string connectionId, string database) =>
        Current.Value = string.IsNullOrEmpty(sessionId) ? null : (sessionId, connectionId, database);

    public sealed class Lease : IAsyncDisposable
    {
        private readonly Session? _session;
        private readonly List<Action> _cleanup = [];

        internal Lease(DbConnection connection, object? session, bool renewed)
        {
            Connection = connection;
            _session = (Session?)session;
            Renewed = renewed;
        }

        public DbConnection Connection { get; }
        public bool Persistent => _session != null;
        /// <summary>Oturumun eski bağlantısı kopmuş, yenisi açılmış.</summary>
        public bool Renewed { get; }
        public DbTransaction? Transaction
        {
            get => _session?.Transaction;
            set { if (_session != null) _session.Transaction = value; }
        }

        /// <summary>Bağlantıya eklenen olay dinleyicileri gibi, çağrı bitince geri alınacaklar.</summary>
        public void OnRelease(Action action) => _cleanup.Add(action);

        public async ValueTask DisposeAsync()
        {
            foreach (var action in _cleanup) action();
            if (_session == null)
            {
                await Connection.DisposeAsync();
                return;
            }
            // çalışırken sekme kapatıldıysa bağlantı şimdi kapanır
            if (_session.Closed) await _session.ResetAsync();
            _session.Gate.Release();
        }
    }

    public static async Task<Lease> LeaseAsync(Func<Task<DbConnection>> open, CancellationToken ct)
    {
        if (Current.Value is not { } current) return new Lease(await open(), null, false);

        var session = All.GetOrAdd(current.Id, _ => new Session());
        await session.Gate.WaitAsync(ct);
        try
        {
            var target = current.ConnectionId + "\n" + current.Database;
            var renewed = false;
            if (session.Connection != null && (session.Target != target || session.Connection.State != ConnectionState.Open))
            {
                renewed = session.Target == target;
                await session.ResetAsync();
            }
            session.Target = target;
            session.ConnectionId = current.ConnectionId;
            session.Connection ??= await open();
            return new Lease(session.Connection, session, renewed);
        }
        catch
        {
            session.Gate.Release();
            throw;
        }
    }

    public static async Task CloseAsync(string sessionId)
    {
        if (!All.TryRemove(sessionId, out var session)) return;
        session.Closed = true;
        if (!await session.Gate.WaitAsync(0)) return;
        await session.ResetAsync();
        session.Gate.Release();
    }

    public static async Task CloseConnectionAsync(string connectionId)
    {
        foreach (var (id, session) in All)
            if (session.ConnectionId == connectionId) await CloseAsync(id);
    }
}
