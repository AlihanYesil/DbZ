using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using dbZ.Models;

namespace dbZ.Services;

public sealed class ConnectionStore
{
    private readonly string _dataDir;
    private readonly string _connectionsPath;
    private readonly string _historyPath;
    private readonly string _savedQueriesPath;
    private readonly object _lock = new();
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
    };

    public ConnectionStore()
    {
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        _dataDir = Path.Combine(appData, "dbZ");
        Directory.CreateDirectory(_dataDir);
        MigrateLegacyData(Path.Combine(appData, "VeloDB"), _dataDir);
        _connectionsPath = Path.Combine(_dataDir, "connections.json");
        _historyPath = Path.Combine(_dataDir, "history.json");
        _savedQueriesPath = Path.Combine(_dataDir, "saved_queries.json");
    }

    private static void MigrateLegacyData(string oldDir, string newDir)
    {
        try
        {
            if (!Directory.Exists(oldDir)) return;
            foreach (var name in new[] { "connections.json", "history.json", "saved_queries.json" })
            {
                var src = Path.Combine(oldDir, name);
                var dst = Path.Combine(newDir, name);
                if (File.Exists(src) && !File.Exists(dst))
                    File.Copy(src, dst, overwrite: false);
            }
        }
        catch { }
    }

    public static string EncryptPassword(string? plain)
    {
        if (string.IsNullOrEmpty(plain)) return "";
        var bytes = Encoding.UTF8.GetBytes(plain);
        var protectedBytes = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
        return Convert.ToBase64String(protectedBytes);
    }

    public static string DecryptPassword(string? encrypted)
    {
        if (string.IsNullOrEmpty(encrypted)) return "";
        try
        {
            var protectedBytes = Convert.FromBase64String(encrypted);
            var bytes = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
            return Encoding.UTF8.GetString(bytes);
        }
        catch
        {
            return "";
        }
    }

    public List<ConnectionProfile> LoadAllInternal()
    {
        lock (_lock)
        {
            if (!File.Exists(_connectionsPath)) return [];
            try
            {
                var json = File.ReadAllText(_connectionsPath);
                return JsonSerializer.Deserialize<List<ConnectionProfile>>(json, JsonOpts) ?? [];
            }
            catch
            {
                return [];
            }
        }
    }

    public List<ConnectionProfile> GetPublicList() =>
        LoadAllInternal().Select(c => c.ToPublicDto()).ToList();

    public ConnectionProfile? GetByIdWithPassword(string id)
    {
        var item = LoadAllInternal().FirstOrDefault(c => c.Id == id);
        if (item == null) return null;
        item.Password = DecryptPassword(item.EncryptedPassword);
        item.SshPassword = DecryptPassword(item.EncryptedSshPassword);
        return item;
    }

    public ConnectionProfile ResolveWithPassword(ConnectionProfile incoming)
    {
        var existing = string.IsNullOrEmpty(incoming.Id) ? null : GetByIdWithPassword(incoming.Id);
        if (existing == null) return incoming;

        if (string.IsNullOrEmpty(incoming.Password))
        {
            incoming.Password = existing.Password;
            incoming.EncryptedPassword = existing.EncryptedPassword;
        }
        // formda boş bırakılan SSH parolası kayıtlı olandır
        incoming.SshPassword ??= existing.SshPassword;
        incoming.SshHostKey = KeptHostKey(incoming, existing);
        return incoming;
    }

    /// <summary>Sunucu anahtarı, adres aynı kaldıkça ve "unut" denmedikçe korunur.</summary>
    private static string KeptHostKey(ConnectionProfile incoming, ConnectionProfile existing) =>
        !incoming.ForgetSshHostKey && incoming.SshHost?.Trim() == existing.SshHost && incoming.SshPort == existing.SshPort
            ? existing.SshHostKey
            : "";

    public void SetSshHostKey(string id, string hostKey)
    {
        lock (_lock)
        {
            var list = LoadAllInternal();
            var item = list.FirstOrDefault(c => c.Id == id);
            if (item == null) return;
            item.SshHostKey = hostKey;
            File.WriteAllText(_connectionsPath, JsonSerializer.Serialize(list, JsonOpts));
        }
    }

    public ConnectionProfile Upsert(ConnectionProfile incoming)
    {
        lock (_lock)
        {
            var list = LoadAllInternal();
            var idx = string.IsNullOrEmpty(incoming.Id)
                ? -1
                : list.FindIndex(c => c.Id == incoming.Id);

            if (string.IsNullOrEmpty(incoming.Id))
                incoming.Id = Guid.NewGuid().ToString("N");

            string? encrypted = idx >= 0 ? list[idx].EncryptedPassword : null;
            if (incoming.Password != null)
            {
                encrypted = string.IsNullOrEmpty(incoming.Password)
                    ? null
                    : EncryptPassword(incoming.Password);
            }

            var encryptedSsh = idx >= 0 ? list[idx].EncryptedSshPassword : null;
            if (incoming.SshPassword != null)
                encryptedSsh = incoming.SshPassword.Length == 0 ? null : EncryptPassword(incoming.SshPassword);

            var stored = new ConnectionProfile
            {
                Id = incoming.Id,
                Name = !string.IsNullOrWhiteSpace(incoming.Name) ? incoming.Name.Trim()
                    : incoming.Engine == "sqlite" ? Path.GetFileName(incoming.Host) ?? "SQLite" : incoming.Host,
                Group = incoming.Group?.Trim() ?? "",
                Starred = incoming.Starred,
                Color = string.IsNullOrWhiteSpace(incoming.Color) ? "#3b82f6" : incoming.Color,
                Engine = incoming.Engine is "mssql" or "mysql" or "redis" or "sqlite" or "oracle" or "mongodb" ? incoming.Engine : "postgres",
                Host = incoming.Host?.Trim() ?? "localhost",
                Port = incoming.Port > 0 ? incoming.Port : incoming.Engine switch { "mssql" => 1433, "mysql" => 3306, "redis" => 6379, "sqlite" => 0, "oracle" => 1521, "mongodb" => 27017, _ => 5432 },
                Database = string.IsNullOrWhiteSpace(incoming.Database)
                    ? incoming.Engine switch { "mssql" => "master", "mysql" => "", "redis" => "0", "sqlite" => "main", "oracle" => "FREEPDB1", "mongodb" => "test", _ => "postgres" }
                    : incoming.Database.Trim(),
                Username = incoming.Username?.Trim() ?? "",
                EncryptedPassword = encrypted,
                HasPassword = !string.IsNullOrEmpty(encrypted),
                UseWindowsAuth = incoming.UseWindowsAuth,
                SslMode = string.IsNullOrWhiteSpace(incoming.SslMode) ? "Prefer" : incoming.SslMode,
                Encrypt = incoming.Encrypt,
                TrustServerCertificate = incoming.TrustServerCertificate,
                UseSsh = incoming.UseSsh && incoming.Engine != "sqlite",
                SshHost = incoming.SshHost?.Trim() ?? "",
                SshPort = incoming.SshPort > 0 ? incoming.SshPort : 22,
                SshUser = incoming.SshUser?.Trim() ?? "",
                SshKeyPath = incoming.SshKeyPath?.Trim() ?? "",
                EncryptedSshPassword = encryptedSsh,
                HasSshPassword = !string.IsNullOrEmpty(encryptedSsh),
                SshHostKey = idx >= 0 ? KeptHostKey(incoming, list[idx]) : "",
                CreatedAt = idx >= 0 ? list[idx].CreatedAt : DateTimeOffset.UtcNow,
                LastConnectedAt = idx >= 0 ? list[idx].LastConnectedAt : null,
            };

            if (idx >= 0) list[idx] = stored;
            else list.Add(stored);

            File.WriteAllText(_connectionsPath, JsonSerializer.Serialize(list, JsonOpts));
            return stored.ToPublicDto();
        }
    }

    /// <summary>Profili şifresiyle birlikte kopyalar (şifre arayüze hiç gönderilmez).</summary>
    public ConnectionProfile Duplicate(string id)
    {
        lock (_lock)
        {
            var list = LoadAllInternal();
            // ayrı bir nesne olmalı: listedeki kaydın kendisi değiştirilirse asıl bağlantı bozulur
            var copy = LoadAllInternal().FirstOrDefault(c => c.Id == id) ?? throw new ArgumentException(Msg.T("Bağlantı bulunamadı.", "Connection not found."));
            copy.Id = Guid.NewGuid().ToString("N");
            copy.Name += Msg.T(" (kopya)", " (copy)");
            copy.CreatedAt = DateTimeOffset.UtcNow;
            copy.LastConnectedAt = null;
            list.Add(copy);
            File.WriteAllText(_connectionsPath, JsonSerializer.Serialize(list, JsonOpts));
            return copy.ToPublicDto();
        }
    }

    public void TouchLastConnected(string id)
    {
        lock (_lock)
        {
            var list = LoadAllInternal();
            var item = list.FirstOrDefault(c => c.Id == id);
            if (item == null) return;
            item.LastConnectedAt = DateTimeOffset.UtcNow;
            File.WriteAllText(_connectionsPath, JsonSerializer.Serialize(list, JsonOpts));
        }
    }

    public bool Delete(string id)
    {
        lock (_lock)
        {
            var list = LoadAllInternal();
            var removed = list.RemoveAll(c => c.Id == id) > 0;
            if (removed)
                File.WriteAllText(_connectionsPath, JsonSerializer.Serialize(list, JsonOpts));
            return removed;
        }
    }

    public List<HistoryEntry> GetHistory()
    {
        lock (_lock)
        {
            if (!File.Exists(_historyPath)) return [];
            try
            {
                return JsonSerializer.Deserialize<List<HistoryEntry>>(File.ReadAllText(_historyPath), JsonOpts) ?? [];
            }
            catch { return []; }
        }
    }

    public void AddHistory(HistoryEntry entry)
    {
        lock (_lock)
        {
            var list = GetHistory();
            list.Insert(0, entry);
            if (list.Count > 250) list = list.Take(250).ToList();
            File.WriteAllText(_historyPath, JsonSerializer.Serialize(list, JsonOpts));
        }
    }

    public void ClearHistory()
    {
        lock (_lock)
        {
            if (File.Exists(_historyPath))
                File.Delete(_historyPath);
        }
    }

    public List<SavedQuery> GetSavedQueries()
    {
        lock (_lock)
        {
            if (!File.Exists(_savedQueriesPath)) return [];
            try
            {
                return JsonSerializer.Deserialize<List<SavedQuery>>(File.ReadAllText(_savedQueriesPath), JsonOpts) ?? [];
            }
            catch { return []; }
        }
    }

    public SavedQuery UpsertSavedQuery(SavedQuery q)
    {
        lock (_lock)
        {
            var list = GetSavedQueries();
            if (string.IsNullOrEmpty(q.Id)) q.Id = Guid.NewGuid().ToString("N");
            q.UpdatedAt = DateTimeOffset.UtcNow;
            var idx = list.FindIndex(x => x.Id == q.Id);
            if (idx >= 0) list[idx] = q;
            else list.Insert(0, q);
            File.WriteAllText(_savedQueriesPath, JsonSerializer.Serialize(list, JsonOpts));
            return q;
        }
    }

    public bool DeleteSavedQuery(string id)
    {
        lock (_lock)
        {
            var list = GetSavedQueries();
            var removed = list.RemoveAll(x => x.Id == id) > 0;
            if (removed)
                File.WriteAllText(_savedQueriesPath, JsonSerializer.Serialize(list, JsonOpts));
            return removed;
        }
    }
}
