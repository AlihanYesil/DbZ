using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using StackExchange.Redis;
using dbZ.Models;

namespace dbZ.Database;

/// <summary>Metin ya da ikili değer. İkiliyse B (base64) dolu olur ve T yalnızca gösterim içindir.</summary>
public sealed class RedisBlob
{
    public string T { get; set; } = "";
    public string? B { get; set; }
}

public sealed class RedisKeyInfo
{
    public RedisBlob Key { get; set; } = new();
    public string Type { get; set; } = "";
}

public sealed class RedisScanResult
{
    public List<RedisKeyInfo> Keys { get; set; } = [];
    public string Cursor { get; set; } = "0";
    public long Total { get; set; }
}

public sealed class RedisItem
{
    public RedisBlob? Field { get; set; }
    public RedisBlob Value { get; set; } = new();
    public string? Score { get; set; }
    public long? Index { get; set; }
    public string? Id { get; set; }
}

public sealed class RedisValueResult
{
    public string Type { get; set; } = "none";
    public long TtlMs { get; set; } = -1;
    public long Length { get; set; }
    public List<RedisItem> Items { get; set; } = [];
    public string Cursor { get; set; } = "0";
    public bool Truncated { get; set; }
}

public sealed class RedisWriteRequest
{
    public RedisBlob Key { get; set; } = new();
    public string Op { get; set; } = "";
    public string? Type { get; set; }
    public RedisBlob? Field { get; set; }
    public RedisBlob? Value { get; set; }
    public RedisBlob? OldValue { get; set; }
    public RedisBlob? NewKey { get; set; }
    public string? Score { get; set; }
    public long? Index { get; set; }
    public string? Id { get; set; }
    public long? Seconds { get; set; }
}

public sealed class RedisCommandResult
{
    public bool Ok { get; set; }
    public string Output { get; set; } = "";
    public long ElapsedMs { get; set; }
}

public sealed class RedisProvider
{
    private const int PageSize = 500;
    private const int MaxStringBytes = 1_000_000;
    private static readonly UTF8Encoding Strict = new(false, true);
    private readonly ConcurrentDictionary<string, Lazy<Task<ConnectionMultiplexer>>> _pool = new();

    private static ConfigurationOptions Options(ConnectionProfile p)
    {
        var options = new ConfigurationOptions
        {
            EndPoints = { { p.Host, p.Port > 0 ? p.Port : 6379 } },
            Password = string.IsNullOrEmpty(p.Password) ? null : p.Password,
            User = string.IsNullOrWhiteSpace(p.Username) ? null : p.Username,
            Ssl = p.Encrypt,
            ConnectTimeout = 8000,
            SyncTimeout = 15000,
            AsyncTimeout = 15000,
            AbortOnConnectFail = true,
            AllowAdmin = true,
            ClientName = "dbZ",
        };
        if (p.Encrypt && p.TrustServerCertificate) options.CertificateValidation += (_, _, _, _) => true;
        return options;
    }

    private async Task<ConnectionMultiplexer> ConnectAsync(ConnectionProfile p)
    {
        var key = string.Join('\u0001', p.Host, p.Port, p.Username, p.Password, p.Encrypt, p.TrustServerCertificate);
        var lazy = _pool.GetOrAdd(key, _ => new Lazy<Task<ConnectionMultiplexer>>(() => ConnectionMultiplexer.ConnectAsync(Options(p))));
        try
        {
            return await lazy.Value;
        }
        catch
        {
            _pool.TryRemove(key, out _);
            throw;
        }
    }

    private static int DbIndex(string? database) => int.TryParse(database, out var n) && n >= 0 ? n : 0;

    private async Task<IDatabase> DbAsync(ConnectionProfile p, string database) => (await ConnectAsync(p)).GetDatabase(DbIndex(database));

    private static RedisBlob Blob(byte[]? bytes)
    {
        if (bytes == null) return new RedisBlob();
        try
        {
            var text = Strict.GetString(bytes);
            if (!text.Contains('\0')) return new RedisBlob { T = text };
        }
        catch (DecoderFallbackException) { }
        var head = Convert.ToHexString(bytes.AsSpan(0, Math.Min(bytes.Length, 64)));
        return new RedisBlob
        {
            T = bytes.Length > 64 ? $"0x{head}… ({bytes.Length:N0} B)" : $"0x{head}",
            B = Convert.ToBase64String(bytes),
        };
    }

    private static RedisBlob Blob(RedisValue value) => Blob((byte[]?)value);

    private static RedisValue Value(RedisBlob? blob) =>
        blob == null ? "" : blob.B != null ? (RedisValue)Convert.FromBase64String(blob.B) : blob.T;

    private static RedisKey Key(RedisBlob blob) => blob.B != null ? (RedisKey)Convert.FromBase64String(blob.B) : blob.T;

    private static long Long(RedisResult r) => long.Parse(r.ToString()!, CultureInfo.InvariantCulture);

    public async Task<ConnectionTestResult> TestAsync(ConnectionProfile profile)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            // Sınama her zaman yeni bağlantıyla yapılır; havuzdaki eski bağlantı sonucu gizlemesin
            await using var mux = await ConnectionMultiplexer.ConnectAsync(Options(profile));
            var db = mux.GetDatabase(DbIndex(profile.Database));
            var info = (await db.ExecuteAsync("INFO", "server")).ToString() ?? "";
            var version = info.Split('\n').FirstOrDefault(l => l.StartsWith("redis_version:"))?["redis_version:".Length..].Trim();
            return new ConnectionTestResult
            {
                Ok = true,
                ServerVersion = $"Redis {version}",
                CurrentDatabase = $"db{DbIndex(profile.Database)}",
                CurrentUser = string.IsNullOrWhiteSpace(profile.Username) ? "default" : profile.Username,
                LatencyMs = sw.ElapsedMilliseconds,
            };
        }
        catch (Exception ex)
        {
            return new ConnectionTestResult { Ok = false, LatencyMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    /// <summary>db0..dbN ve anahtar sayıları.</summary>
    public async Task<List<DatabaseInfo>> ListDatabasesAsync(ConnectionProfile profile)
    {
        var mux = await ConnectAsync(profile);
        var db = mux.GetDatabase(0);
        var count = 16;
        try
        {
            var config = (RedisResult[])(await db.ExecuteAsync("CONFIG", "GET", "databases"))!;
            if (config.Length == 2) count = (int)Long(config[1]);
        }
        catch (RedisException) { } // yönetilen sunucularda CONFIG kapalı olabilir

        var keys = new Dictionary<int, long>();
        var info = (await db.ExecuteAsync("INFO", "keyspace")).ToString() ?? "";
        foreach (var line in info.Split('\n'))
        {
            var colon = line.IndexOf(':');
            if (colon < 3 || !line.StartsWith("db") || !int.TryParse(line.AsSpan(2, colon - 2), out var n)) continue;
            var first = line[(colon + 1)..].Split(',')[0];
            if (first.StartsWith("keys=") && long.TryParse(first[5..], out var k)) keys[n] = k;
        }
        count = Math.Max(count, keys.Count == 0 ? 1 : keys.Keys.Max() + 1);
        return Enumerable.Range(0, count)
            .Select(i => new DatabaseInfo
            {
                Name = i.ToString(CultureInfo.InvariantCulture),
                SizeBytes = keys.GetValueOrDefault(i), // Redis'te anahtar sayısı
                IsDefault = i == DbIndex(profile.Database),
            })
            .ToList();
    }

    public async Task<RedisScanResult> ScanAsync(ConnectionProfile profile, string database, string pattern, string cursor, int limit)
    {
        var db = await DbAsync(profile, database);
        var result = new RedisScanResult { Total = Long(await db.ExecuteAsync("DBSIZE")) };
        var names = new List<byte[]>();
        var seen = new HashSet<string>();
        var sw = Stopwatch.StartNew();
        do
        {
            var reply = (RedisResult[])(await db.ExecuteAsync("SCAN", cursor, "MATCH", pattern, "COUNT", 1000))!;
            cursor = reply[0].ToString()!;
            foreach (var item in (RedisResult[])reply[1]!)
            {
                var bytes = (byte[])item!;
                if (seen.Add(Convert.ToBase64String(bytes))) names.Add(bytes);
            }
        }
        while (cursor != "0" && names.Count < limit && sw.ElapsedMilliseconds < 5000);

        var types = names.Select(n => db.KeyTypeAsync((RedisKey)n)).ToList();
        await Task.WhenAll(types);
        result.Keys = names.Select((n, i) => new RedisKeyInfo { Key = Blob(n), Type = TypeName(types[i].Result) }).ToList();
        result.Cursor = cursor;
        return result;
    }

    private static string TypeName(RedisType type) => type switch
    {
        RedisType.String => "string",
        RedisType.List => "list",
        RedisType.Set => "set",
        RedisType.SortedSet => "zset",
        RedisType.Hash => "hash",
        RedisType.Stream => "stream",
        RedisType.None => "none",
        _ => "other",
    };

    public async Task<RedisValueResult> GetAsync(ConnectionProfile profile, string database, RedisBlob name, string cursor)
    {
        var db = await DbAsync(profile, database);
        var key = Key(name);
        var result = new RedisValueResult { Type = (await db.ExecuteAsync("TYPE", key)).ToString()! };
        if (result.Type == "none") return result;
        result.TtlMs = Long(await db.ExecuteAsync("PTTL", key));
        var offset = long.TryParse(cursor, out var o) ? o : 0;

        switch (result.Type)
        {
            case "string":
                result.Length = await db.StringLengthAsync(key);
                result.Truncated = result.Length > MaxStringBytes;
                result.Items.Add(new RedisItem
                {
                    Value = Blob(result.Truncated ? await db.StringGetRangeAsync(key, 0, MaxStringBytes - 1) : await db.StringGetAsync(key)),
                });
                break;

            case "hash":
            case "set":
            {
                var hash = result.Type == "hash";
                result.Length = hash ? await db.HashLengthAsync(key) : await db.SetLengthAsync(key);
                var next = cursor;
                do
                {
                    var reply = (RedisResult[])(await db.ExecuteAsync(hash ? "HSCAN" : "SSCAN", key, next, "COUNT", PageSize))!;
                    next = reply[0].ToString()!;
                    var values = (RedisResult[])reply[1]!;
                    for (var i = 0; i < values.Length; i += hash ? 2 : 1)
                    {
                        result.Items.Add(hash
                            ? new RedisItem { Field = Blob((byte[])values[i]!), Value = Blob((byte[])values[i + 1]!) }
                            : new RedisItem { Value = Blob((byte[])values[i]!) });
                    }
                }
                while (next != "0" && result.Items.Count < PageSize);
                result.Cursor = next;
                break;
            }

            case "list":
            {
                result.Length = await db.ListLengthAsync(key);
                var values = await db.ListRangeAsync(key, offset, offset + PageSize - 1);
                result.Items.AddRange(values.Select((v, i) => new RedisItem { Index = offset + i, Value = Blob(v) }));
                result.Cursor = offset + values.Length < result.Length ? (offset + values.Length).ToString() : "0";
                break;
            }

            case "zset":
            {
                result.Length = await db.SortedSetLengthAsync(key);
                var values = await db.SortedSetRangeByRankWithScoresAsync(key, offset, offset + PageSize - 1);
                result.Items.AddRange(values.Select(v => new RedisItem { Value = Blob(v.Element), Score = v.Score.ToString("R", CultureInfo.InvariantCulture) }));
                result.Cursor = offset + values.Length < result.Length ? (offset + values.Length).ToString() : "0";
                break;
            }

            case "stream":
            {
                result.Length = await db.StreamLengthAsync(key);
                var entries = await db.StreamRangeAsync(key, count: PageSize, messageOrder: Order.Descending);
                foreach (var entry in entries)
                    foreach (var pair in entry.Values)
                        result.Items.Add(new RedisItem { Id = entry.Id, Field = Blob(pair.Name), Value = Blob(pair.Value) });
                result.Truncated = entries.Length < result.Length;
                break;
            }
        }
        return result;
    }

    public async Task WriteAsync(ConnectionProfile profile, string database, RedisWriteRequest r)
    {
        var db = await DbAsync(profile, database);
        var key = Key(r.Key);
        double Score() => double.TryParse((r.Score ?? "").Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out var s)
            ? s
            : throw new InvalidOperationException(Msg.T("Skor bir sayı olmalı.", "The score must be a number."));

        switch (r.Op)
        {
            case "create":
                if (await db.KeyExistsAsync(key)) throw new InvalidOperationException(Msg.T("Bu adda bir anahtar zaten var.", "A key with this name already exists."));
                switch (r.Type)
                {
                    case "string": await db.StringSetAsync(key, Value(r.Value)); break;
                    case "hash": await db.HashSetAsync(key, Value(r.Field), Value(r.Value)); break;
                    case "list": await db.ListRightPushAsync(key, Value(r.Value)); break;
                    case "set": await db.SetAddAsync(key, Value(r.Value)); break;
                    case "zset": await db.SortedSetAddAsync(key, Value(r.Value), Score()); break;
                    case "stream": await db.StreamAddAsync(key, Value(r.Field), Value(r.Value)); break;
                    default: throw new InvalidOperationException("Bilinmeyen tip.");
                }
                break;
            case "setString": await db.ExecuteAsync("SET", key, Value(r.Value), "KEEPTTL"); break;
            case "hset":
                // alan adı değiştiyse eskisi silinir
                if (r.OldValue != null && Value(r.OldValue) != Value(r.Field)) await db.HashDeleteAsync(key, Value(r.OldValue));
                await db.HashSetAsync(key, Value(r.Field), Value(r.Value));
                break;
            case "hdel": await db.HashDeleteAsync(key, Value(r.Field)); break;
            case "lpush": await db.ListRightPushAsync(key, Value(r.Value)); break;
            case "lset":
            case "lrem":
            {
                var index = r.Index ?? 0;
                // Arada liste değiştiyse yanlış öğeye dokunulmasın
                if (r.OldValue != null && await db.ListGetByIndexAsync(key, index) != Value(r.OldValue))
                    throw new InvalidOperationException(Msg.T("Liste bu arada değişmiş; yenileyip tekrar deneyin.", "The list changed meanwhile; refresh and try again."));
                if (r.Op == "lset") await db.ListSetByIndexAsync(key, index, Value(r.Value));
                else
                {
                    var marker = "__dbz_sil_" + Guid.NewGuid().ToString("N");
                    await db.ListSetByIndexAsync(key, index, marker);
                    await db.ListRemoveAsync(key, marker, 1);
                }
                break;
            }
            case "sadd":
                await db.SetAddAsync(key, Value(r.Value));
                if (r.OldValue != null && Value(r.OldValue) != Value(r.Value)) await db.SetRemoveAsync(key, Value(r.OldValue));
                break;
            case "srem": await db.SetRemoveAsync(key, Value(r.Value)); break;
            case "zadd":
                await db.SortedSetAddAsync(key, Value(r.Value), Score());
                if (r.OldValue != null && Value(r.OldValue) != Value(r.Value)) await db.SortedSetRemoveAsync(key, Value(r.OldValue));
                break;
            case "zrem": await db.SortedSetRemoveAsync(key, Value(r.Value)); break;
            case "xadd": await db.StreamAddAsync(key, Value(r.Field), Value(r.Value)); break;
            case "xdel": await db.StreamDeleteAsync(key, [r.Id ?? ""]); break;
            case "ttl":
                if (r.Seconds is > 0) await db.KeyExpireAsync(key, TimeSpan.FromSeconds(r.Seconds.Value));
                else await db.KeyPersistAsync(key);
                break;
            case "rename":
                if (!await db.KeyRenameAsync(key, Key(r.NewKey ?? throw new InvalidOperationException(Msg.T("Yeni ad boş.", "The new name is empty."))), When.NotExists))
                    throw new InvalidOperationException(Msg.T("Bu adda bir anahtar zaten var.", "A key with this name already exists."));
                break;
            case "delete": await db.KeyDeleteAsync(key); break;
            default: throw new InvalidOperationException(Msg.T($"Bilinmeyen işlem: {r.Op}", $"Unknown operation: {r.Op}"));
        }
    }

    public async Task<RedisCommandResult> CommandAsync(ConnectionProfile profile, string database, string line)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            var args = Split(line);
            if (args.Count == 0) throw new InvalidOperationException(Msg.T("Komut boş.", "The command is empty."));
            var name = args[0].ToUpperInvariant();
            if (name is "SUBSCRIBE" or "PSUBSCRIBE" or "SSUBSCRIBE" or "MONITOR" or "BLPOP" or "BRPOP" or "BLMOVE" or "BZPOPMIN" or "BZPOPMAX" or "MULTI" or "EXEC" or "SELECT" or "AUTH" or "SHUTDOWN")
                throw new InvalidOperationException($"{name} konsolda desteklenmiyor.");
            var db = await DbAsync(profile, database);
            var reply = await db.ExecuteAsync(name, args.Skip(1).Cast<object>().ToArray());
            var output = new StringBuilder();
            Format(reply, "", output);
            return new RedisCommandResult { Ok = true, Output = output.ToString().TrimEnd(), ElapsedMs = sw.ElapsedMilliseconds };
        }
        catch (Exception ex)
        {
            return new RedisCommandResult { Ok = false, Output = ex.Message, ElapsedMs = sw.ElapsedMilliseconds };
        }
    }

    /// <summary>redis-cli benzeri: boşlukla ayrılır, tırnak içi tek parçadır.</summary>
    private static List<string> Split(string line)
    {
        var args = new List<string>();
        var current = new StringBuilder();
        var quote = '\0';
        var started = false;
        for (var i = 0; i < line.Length; i++)
        {
            var c = line[i];
            if (quote != '\0')
            {
                if (c == '\\' && quote == '"' && i + 1 < line.Length)
                {
                    var next = line[++i];
                    current.Append(next switch { 'n' => '\n', 't' => '\t', 'r' => '\r', _ => next });
                }
                else if (c == quote) quote = '\0';
                else current.Append(c);
            }
            else if (c is '"' or '\'') { quote = c; started = true; }
            else if (char.IsWhiteSpace(c))
            {
                if (started) { args.Add(current.ToString()); current.Clear(); started = false; }
            }
            else { current.Append(c); started = true; }
        }
        if (quote != '\0') throw new InvalidOperationException(Msg.T("Kapanmamış tırnak.", "Unclosed quote."));
        if (started) args.Add(current.ToString());
        return args;
    }

    private static void Format(RedisResult reply, string indent, StringBuilder output)
    {
        if (reply.IsNull) output.AppendLine("(nil)");
        else if (reply.Resp2Type == ResultType.Array)
        {
            var items = (RedisResult[])reply!;
            if (items.Length == 0) output.AppendLine(Msg.T("(boş dizi)", "(empty array)"));
            for (var i = 0; i < items.Length && output.Length < 500_000; i++)
            {
                var label = $"{i + 1}) ";
                if (i > 0) output.Append(indent);
                output.Append(label);
                Format(items[i], indent + new string(' ', label.Length), output);
            }
        }
        else if (reply.Resp2Type == ResultType.Integer) output.AppendLine($"(integer) {reply}");
        else if (reply.Resp2Type == ResultType.BulkString) output.AppendLine(Blob((byte[]?)reply).T);
        else output.AppendLine(reply.ToString());
    }
}
