using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using dbZ.Models;
using MongoDB.Bson;
using MongoDB.Bson.IO;
using MongoDB.Bson.Serialization;
using MongoDB.Driver;

namespace dbZ.Database;

/// <summary>
/// MongoDB. Koleksiyon = tablo, veritabanı = tek "şema". Sütunlar belgelerin üst düzey alanlarıdır;
/// sorgu ekranı kabuk yazımını (db.ad.find(...)) anlar.
/// </summary>
public sealed class MongoProvider : IDatabaseProvider
{
    private const int SampleSize = 200;

    private static MongoClient Client(ConnectionProfile p)
    {
        MongoClientSettings settings;
        if (p.Host.StartsWith("mongodb", StringComparison.OrdinalIgnoreCase) && p.Host.Contains("://"))
        {
            // Host alanına tam bağlantı adresi (mongodb+srv://...) yazılabilir
            settings = MongoClientSettings.FromConnectionString(p.Host);
        }
        else
        {
            settings = new MongoClientSettings
            {
                Server = new MongoServerAddress(p.Host, p.Port > 0 ? p.Port : 27017),
                DirectConnection = true,
                UseTls = p.SslMode is "Require" or "VerifyFull",
                AllowInsecureTls = p.SslMode == "Require" && p.TrustServerCertificate,
            };
        }
        if (!string.IsNullOrEmpty(p.Username))
            {
            var source = Regex.Match(p.Host, @"[?&]authSource=([^&]+)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            settings.Credential = MongoCredential.CreateCredential(source.Success ? Uri.UnescapeDataString(source.Groups[1].Value) : "admin", p.Username, p.Password ?? "");
        }
        settings.ServerSelectionTimeout = TimeSpan.FromSeconds(8);
        settings.ConnectTimeout = TimeSpan.FromSeconds(8);
        settings.ApplicationName = "dbZ";
        return new MongoClient(settings);
    }

    private static IMongoDatabase Db(ConnectionProfile p, string? database) =>
        Client(p).GetDatabase(string.IsNullOrWhiteSpace(database) ? "test" : database);

    private static IMongoCollection<BsonDocument> Collection(ConnectionProfile p, string database, string name) =>
        Db(p, database).GetCollection<BsonDocument>(name);

    public async Task<ConnectionTestResult> TestConnectionAsync(ConnectionProfile profile, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        try
        {
            var admin = Client(profile).GetDatabase("admin");
            var info = await admin.RunCommandAsync<BsonDocument>(new BsonDocument("buildInfo", 1), cancellationToken: ct);
            // buildInfo parolasız da çalışır; yetkiyi asıl veritabanında doğrula
            await Db(profile, profile.Database).ListCollectionNamesAsync(cancellationToken: ct);
            return new ConnectionTestResult
            {
                Ok = true,
                ServerVersion = $"MongoDB {info.GetValue("version", "?")}",
                CurrentDatabase = profile.Database,
                CurrentUser = string.IsNullOrEmpty(profile.Username) ? "kimliksiz" : profile.Username,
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
        try
        {
            using var cursor = await Client(profile).ListDatabasesAsync(ct);
            return (await cursor.ToListAsync(ct))
                .Select(d => new DatabaseInfo
                {
                    Name = d["name"].AsString,
                    SizeBytes = d.TryGetValue("sizeOnDisk", out var s) ? s.ToInt64() : null,
                    IsDefault = d["name"].AsString == profile.Database,
                })
                .OrderBy(d => d.Name)
                .ToList();
        }
        catch (MongoCommandException) when (!string.IsNullOrWhiteSpace(profile.Database))
        {
            // Listeleme yetkisi olmayan kullanıcı yalnızca kendi veritabanını görür
            return [new DatabaseInfo { Name = profile.Database, IsDefault = true }];
        }
    }

    private static async Task<List<(string Name, bool IsView)>> CollectionsAsync(ConnectionProfile p, string database, CancellationToken ct)
    {
        using var cursor = await Db(p, database).ListCollectionsAsync(cancellationToken: ct);
        return (await cursor.ToListAsync(ct))
            .Select(c => (Name: c["name"].AsString, IsView: c.GetValue("type", "collection").AsString == "view"))
            .Where(c => !c.Name.StartsWith("system."))
            .OrderBy(c => c.Name)
            .ToList();
    }

    public async Task<List<SchemaInfo>> ListSchemasAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        var all = await CollectionsAsync(profile, database, ct);
        return [new SchemaInfo { Name = database, TableCount = all.Count(c => !c.IsView), ViewCount = all.Count(c => c.IsView) }];
    }

    public async Task<List<DbObjectInfo>> ListObjectsAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct) =>
        (await CollectionsAsync(profile, database, ct))
        .Select(c => new DbObjectInfo { Kind = c.IsView ? "view" : "table", Schema = database, Name = c.Name })
        .ToList();

    /// <summary>Alanlar, ilk görüldükleri sırayla; _id her zaman başta.</summary>
    private static List<(string Name, BsonType Type)> Fields(IReadOnlyList<BsonDocument> docs)
    {
        var order = new List<string>();
        var types = new Dictionary<string, BsonType>();
        foreach (var doc in docs)
        {
            foreach (var e in doc)
            {
                if (!types.TryGetValue(e.Name, out var known))
                {
                    order.Add(e.Name);
                    types[e.Name] = e.Value.BsonType;
                }
                else if (known == BsonType.Null) types[e.Name] = e.Value.BsonType;
                else if (e.Value.BsonType != known && e.Value.BsonType != BsonType.Null) types[e.Name] = BsonType.Undefined; // karışık
            }
        }
        if (order.Remove("_id")) order.Insert(0, "_id");
        return order.Select(n => (n, types[n])).ToList();
    }

    private static string TypeName(BsonType t) => t switch
    {
        BsonType.ObjectId => "objectId",
        BsonType.String => "string",
        BsonType.Int32 => "int",
        BsonType.Int64 => "long",
        BsonType.Double => "double",
        BsonType.Decimal128 => "decimal",
        BsonType.Boolean => "bool",
        BsonType.DateTime => "date",
        BsonType.Document => "object",
        BsonType.Array => "array",
        BsonType.Binary => "binData",
        BsonType.Null => "null",
        _ => "mixed",
    };

    private static bool IsNumber(BsonType t) => t is BsonType.Int32 or BsonType.Int64 or BsonType.Double or BsonType.Decimal128;

    private static readonly JsonWriterSettings Relaxed = new() { OutputMode = JsonOutputMode.RelaxedExtendedJson };

    private static object? Display(BsonValue v) => v.BsonType switch
    {
        BsonType.Null or BsonType.Undefined => null,
        BsonType.String => v.AsString,
        BsonType.Int32 => v.AsInt32,
        BsonType.Int64 => Math.Abs((double)v.AsInt64) > 9007199254740991d ? v.AsInt64.ToString() : v.AsInt64,
        BsonType.Double => double.IsFinite(v.AsDouble) ? v.AsDouble : v.AsDouble.ToString(CultureInfo.InvariantCulture),
        BsonType.Decimal128 => v.AsDecimal128.ToString(),
        BsonType.Boolean => v.AsBoolean,
        BsonType.ObjectId => v.AsObjectId.ToString(),
        BsonType.DateTime => v.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture),
        BsonType.Binary => $"0x{Convert.ToHexString(v.AsBsonBinaryData.Bytes)}",
        _ => v.ToJson(Relaxed),
    };

    private static (List<ResultColumn> Columns, List<object?[]> Rows) Table(IReadOnlyList<BsonDocument> docs, IEnumerable<string>? known = null)
    {
        var fields = Fields(docs);
        // boş sayfada da sütun başlıkları görünsün
        foreach (var name in known ?? [])
            if (fields.All(f => f.Name != name)) fields.Add((name, BsonType.Null));
        var columns = fields.Select(f => new ResultColumn
        {
            Name = f.Name,
            DataType = TypeName(f.Type),
            IsNumeric = IsNumber(f.Type),
            IsBoolean = f.Type == BsonType.Boolean,
            IsJson = f.Type is BsonType.Document or BsonType.Array,
            IsDate = f.Type == BsonType.DateTime,
        }).ToList();
        var rows = docs.Select(d => fields.Select(f => d.TryGetValue(f.Name, out var v) ? Display(v) : null).ToArray()).ToList();
        return (columns, rows);
    }

    private static Task<List<BsonDocument>> SampleAsync(IMongoCollection<BsonDocument> coll, CancellationToken ct) =>
        coll.Find(FilterDefinition<BsonDocument>.Empty).Limit(SampleSize).ToListAsync(ct);

    public async Task<TableStructure> GetTableStructureAsync(ConnectionProfile profile, string database, string schema, string table, CancellationToken ct)
    {
        var coll = Collection(profile, database, table);
        var isView = (await CollectionsAsync(profile, database, ct)).Any(c => c.Name == table && c.IsView);
        var fields = Fields(await SampleAsync(coll, ct));
        if (fields.All(f => f.Name != "_id")) fields.Insert(0, ("_id", BsonType.ObjectId));
        var structure = new TableStructure
        {
            Schema = database,
            Table = table,
            Kind = isView ? "view" : "table",
            Columns = fields.Select((f, i) => new ColumnInfo
            {
                Ordinal = i + 1,
                Name = f.Name,
                DataType = TypeName(f.Type),
                RawType = TypeName(f.Type),
                IsNullable = f.Name != "_id",
                IsPrimaryKey = f.Name == "_id",
                IsIdentity = f.Name == "_id",
            }).ToList(),
        };
        if (isView) return structure;

        using var cursor = await coll.Indexes.ListAsync(ct);
        foreach (var index in await cursor.ToListAsync(ct))
        {
            structure.Indexes.Add(new IndexInfo
            {
                Name = index["name"].AsString,
                IsUnique = index["name"] == "_id_" || index.GetValue("unique", false).ToBoolean(),
                IsPrimary = index["name"] == "_id_",
                Type = "BTREE",
                Columns = index["key"].AsBsonDocument.Names.ToList(),
            });
        }
        structure.RowCount = await coll.EstimatedDocumentCountAsync(cancellationToken: ct);
        structure.Ddl = string.Join("\n", structure.Indexes.Where(i => !i.IsPrimary).Select(i =>
            $"db.getCollection(\"{table}\").createIndex({{ {string.Join(", ", i.Columns.Select(c => $"\"{c}\": 1"))} }}{(i.IsUnique ? ", { unique: true }" : "")});"));
        return structure;
    }

    public Task<SchemaDiagram> GetSchemaDiagramAsync(ConnectionProfile profile, string database, string schema, CancellationToken ct) =>
        Task.FromResult(new SchemaDiagram { Schema = database });

    public async Task<List<CompletionItem>> GetCompletionsAsync(ConnectionProfile profile, string database, CancellationToken ct)
    {
        var items = new List<CompletionItem>();
        foreach (var (name, isView) in (await CollectionsAsync(profile, database, ct)).Take(100))
        {
            var docs = await Collection(profile, database, name).Find(FilterDefinition<BsonDocument>.Empty).Limit(20).ToListAsync(ct);
            items.Add(new CompletionItem { Schema = database, Table = name, Kind = isView ? "view" : "table", Columns = Fields(docs).Select(f => f.Name).ToList() });
        }
        return items;
    }

    private static BsonDocument ParseDocument(string? text) =>
        string.IsNullOrWhiteSpace(text) ? [] : BsonSerializer.Deserialize<BsonDocument>(text);

    public async Task<QueryResult> GetTableDataAsync(ConnectionProfile profile, TableDataRequest request, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var reqId = request.RequestId ?? Guid.NewGuid().ToString("N");
        var pageSize = Math.Clamp(request.PageSize, 10, 10000);
        var skip = (int)Math.Min(int.MaxValue, (long)(Math.Max(1, request.Page) - 1) * pageSize);
        try
        {
            var coll = Collection(profile, request.Database, request.Table);
            var filter = ParseDocument(request.Filter);
            var sort = new BsonDocument();
            if (request.Sorts is { Count: > 0 })
                foreach (var s in request.Sorts.Where(s => !string.IsNullOrWhiteSpace(s.Column)))
                    sort[s.Column] = string.Equals(s.Dir, "DESC", StringComparison.OrdinalIgnoreCase) ? -1 : 1;
            else if (!string.IsNullOrWhiteSpace(request.OrderBy))
                sort[request.OrderBy] = string.Equals(request.OrderDir, "DESC", StringComparison.OrdinalIgnoreCase) ? -1 : 1;

            var find = coll.Find(filter);
            if (sort.ElementCount > 0) find = find.Sort(sort);
            var docs = await find.Skip(skip).Limit(pageSize).ToListAsync(ct);
            var (columns, rows) = Table(docs, docs.Count == 0 ? ["_id"] : null);
            return new QueryResult
            {
                RequestId = reqId,
                StatementType = "SELECT",
                Columns = columns,
                Rows = rows,
                RowCount = rows.Count,
                TotalCount = await coll.CountDocumentsAsync(filter, cancellationToken: ct),
                ElapsedMs = sw.ElapsedMilliseconds,
            };
        }
        catch (Exception ex)
        {
            return new QueryResult { RequestId = reqId, Ok = false, Cancelled = ct.IsCancellationRequested, ElapsedMs = sw.ElapsedMilliseconds, Error = ex.Message };
        }
    }

    // ---- Sorgu ekranı: kabuk yazımı ----

    private sealed record Call(string Name, BsonArray Args);

    /// <summary>Yorumları atar; metin içindeki // ve /* dokunulmaz.</summary>
    private static string StripComments(string text) =>
        Regex.Replace(text, """("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|//[^\n]*|/\*[\s\S]*?\*/""", m => m.Groups[1].Success ? m.Value : " ").Trim().TrimEnd(';').Trim();

    /// <summary>"db.ad.find({..}).sort({..})" metnini koleksiyon adı ve çağrı zincirine ayırır.</summary>
    private static (string? Collection, List<Call> Calls) Parse(string text)
    {
        var help = Msg.T("MongoDB sorgusu db.koleksiyon.find({...}) biçiminde olmalı (ya da { komut: 1 }).", "A MongoDB query must look like db.collection.find({...}) (or { command: 1 }).");
        var head = Regex.Match(text, """^db\s*(?:\.\s*getCollection\s*\(\s*(?:"([^"]*)"|'([^']*)')\s*\)|((?:\.\s*[\w$-]+(?![\w$-]|\s*\())+))?\s*""");
        if (!head.Success) throw new ArgumentException(help);
        var name = head.Groups[1].Success ? head.Groups[1].Value
            : head.Groups[2].Success ? head.Groups[2].Value
            : head.Groups[3].Success ? Regex.Replace(head.Groups[3].Value, @"\s", "").TrimStart('.')
            : null;

        var calls = new List<Call>();
        var i = head.Length;
        while (i < text.Length)
        {
            var m = Regex.Match(text[i..], @"^\s*\.\s*(\w+)\s*\(");
            if (!m.Success) throw new ArgumentException(help);
            var start = i + m.Length;
            var depth = 1;
            var j = start;
            for (; j < text.Length && depth > 0; j++)
            {
                var c = text[j];
                if (c is '"' or '\'')
                {
                    for (j++; j < text.Length && text[j] != c; j++)
                        if (text[j] == '\\') j++;
                }
                else if (c == '(') depth++;
                else if (c == ')') depth--;
            }
            if (depth != 0) throw new ArgumentException(Msg.T("Parantez kapanmamış.", "Unclosed bracket."));
            var args = text[start..(j - 1)];
            calls.Add(new Call(m.Groups[1].Value, string.IsNullOrWhiteSpace(args) ? [] : BsonSerializer.Deserialize<BsonArray>($"[{args}]")));
            i = j;
        }
        if (calls.Count == 0) throw new ArgumentException(help);
        return (name, calls);
    }

    private static BsonDocument Arg(Call call, int index) =>
        call.Args.Count > index && call.Args[index].IsBsonDocument ? call.Args[index].AsBsonDocument : [];

    private static BsonDocument Required(Call call, int index) =>
        call.Args.Count > index && call.Args[index].IsBsonDocument
            ? call.Args[index].AsBsonDocument
            : throw new ArgumentException(Msg.T($"{call.Name}: {index + 1}. parametre {{ }} biçiminde olmalı.", $"{call.Name}: parameter {index + 1} must be in {{ }} form."));

    public async Task<QueryResult> ExecuteQueryAsync(ConnectionProfile profile, string database, string sql, int maxRows, string requestId, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var result = new QueryResult { RequestId = requestId, StatementType = "SELECT" };
        var limit = maxRows > 0 ? maxRows : 1000;
        try
        {
            var text = StripComments(sql);
            var db = Db(profile, database);

            void Show(List<BsonDocument> docs)
            {
                result.Truncated = docs.Count > limit;
                if (result.Truncated) docs.RemoveAt(docs.Count - 1);
                (result.Columns, result.Rows) = Table(docs);
                result.RowCount = result.Rows.Count;
            }
            void Done(long affected, string message)
            {
                result.StatementType = "UPDATE";
                result.AffectedRows = (int)Math.Min(int.MaxValue, affected);
                result.Messages.Add(message);
            }

            if (text.StartsWith('{'))
            {
                Show([await db.RunCommandAsync<BsonDocument>(ParseDocument(text), cancellationToken: ct)]);
            }
            else
            {
                var (name, calls) = Parse(text);
                var call = calls[0];
                if (name == null)
                {
                    switch (call.Name)
                    {
                        case "getCollectionNames":
                        case "getCollectionInfos":
                            Show((await CollectionsAsync(profile, database, ct)).Select(c => new BsonDocument { { "name", c.Name }, { "type", c.IsView ? "view" : "collection" } }).ToList());
                            break;
                        case "runCommand":
                        case "adminCommand":
                            var target = call.Name == "adminCommand" ? db.Client.GetDatabase("admin") : db;
                            Show([await target.RunCommandAsync<BsonDocument>(Required(call, 0), cancellationToken: ct)]);
                            break;
                        case "stats":
                            Show([await db.RunCommandAsync<BsonDocument>(new BsonDocument("dbStats", 1), cancellationToken: ct)]);
                            break;
                        case "createCollection":
                            await db.CreateCollectionAsync(call.Args[0].AsString, cancellationToken: ct);
                            Done(0, Msg.T("Koleksiyon oluşturuldu.", "Collection created."));
                            break;
                        case "dropDatabase":
                            await db.Client.DropDatabaseAsync(database, ct);
                            Done(0, Msg.T("Veritabanı silindi.", "Database dropped."));
                            break;
                        default:
                            throw new NotSupportedException($"db.{call.Name}() desteklenmiyor. db.runCommand({{...}}) ile deneyin.");
                    }
                }
                else
                {
                    var coll = db.GetCollection<BsonDocument>(name);
                    var filter = Arg(call, 0);
                    switch (call.Name)
                    {
                        case "find":
                        case "findOne":
                        {
                            var find = coll.Find(filter);
                            if (call.Args.Count > 1) find = find.Project<BsonDocument>(Required(call, 1));
                            int? take = call.Name == "findOne" ? 1 : null;
                            foreach (var next in calls.Skip(1))
                            {
                                if (next.Name == "sort") find = find.Sort(Required(next, 0));
                                else if (next.Name == "skip") find = find.Skip(next.Args[0].ToInt32());
                                else if (next.Name == "limit") take = next.Args[0].ToInt32();
                                else if (next.Name == "count")
                                {
                                    Show([new BsonDocument("count", await coll.CountDocumentsAsync(filter, cancellationToken: ct))]);
                                    take = -1;
                                }
                                else if (next.Name is not ("pretty" or "toArray")) throw new NotSupportedException($".{next.Name}() desteklenmiyor.");
                            }
                            if (take == -1) break;
                            Show(await find.Limit(take is > 0 && take <= limit ? take : limit + 1).ToListAsync(ct));
                            break;
                        }
                        case "countDocuments":
                        case "count":
                            Show([new BsonDocument("count", await coll.CountDocumentsAsync(filter, cancellationToken: ct))]);
                            break;
                        case "distinct":
                        {
                            using var cursor = await coll.DistinctAsync<BsonValue>(call.Args[0].AsString, Arg(call, 1), cancellationToken: ct);
                            Show((await cursor.ToListAsync(ct)).Take(limit + 1).Select(v => new BsonDocument(call.Args[0].AsString, v)).ToList());
                            break;
                        }
                        case "aggregate":
                        {
                            var stages = call.Args.Count > 0 && call.Args[0].IsBsonArray ? call.Args[0].AsBsonArray : call.Args;
                            var pipeline = stages.Select(s => s.AsBsonDocument).ToList();
                            // $out / $merge son aşama olmalı; diğerlerine satır sınırı eklenir
                            if (!pipeline.Any(s => s.Contains("$out") || s.Contains("$merge"))) pipeline.Add(new BsonDocument("$limit", limit + 1));
                            using var cursor = await coll.AggregateAsync<BsonDocument>(pipeline.ToArray(), cancellationToken: ct);
                            Show(await cursor.ToListAsync(ct));
                            break;
                        }
                        case "insertOne":
                            await coll.InsertOneAsync(Required(call, 0), cancellationToken: ct);
                            Done(1, "1 belge eklendi.");
                            break;
                        case "insertMany":
                        {
                            var docs = call.Args[0].AsBsonArray.Select(v => v.AsBsonDocument).ToList();
                            await coll.InsertManyAsync(docs, cancellationToken: ct);
                            Done(docs.Count, $"{docs.Count} belge eklendi.");
                            break;
                        }
                        case "updateOne":
                        case "updateMany":
                        {
                            var update = call.Args.Count > 1 && call.Args[1].IsBsonArray
                                ? (UpdateDefinition<BsonDocument>)PipelineDefinition<BsonDocument, BsonDocument>.Create(call.Args[1].AsBsonArray.Select(v => v.AsBsonDocument))
                                : Required(call, 1);
                            var options = new UpdateOptions { IsUpsert = Arg(call, 2).GetValue("upsert", false).ToBoolean() };
                            // boş filtre yalnızca açıkça yazılırsa kabul edilir
                            Required(call, 0);
                            var r = call.Name == "updateOne"
                                ? await coll.UpdateOneAsync(filter, update, options, ct)
                                : await coll.UpdateManyAsync(filter, update, options, ct);
                            Done(r.ModifiedCount, Msg.T($"{r.MatchedCount} belge eşleşti, {r.ModifiedCount} güncellendi.", $"{r.MatchedCount} documents matched, {r.ModifiedCount} updated."));
                            break;
                        }
                        case "replaceOne":
                        {
                            var r = await coll.ReplaceOneAsync(Required(call, 0), Required(call, 1), cancellationToken: ct);
                            Done(r.ModifiedCount, Msg.T($"{r.ModifiedCount} belge değiştirildi.", $"{r.ModifiedCount} documents replaced."));
                            break;
                        }
                        case "deleteOne":
                        case "deleteMany":
                        {
                            var by = Required(call, 0);
                            var r = call.Name == "deleteOne" ? await coll.DeleteOneAsync(by, ct) : await coll.DeleteManyAsync(by, ct);
                            Done(r.DeletedCount, $"{r.DeletedCount} belge silindi.");
                            break;
                        }
                        case "createIndex":
                        {
                            var options = Arg(call, 1);
                            var index = await coll.Indexes.CreateOneAsync(new CreateIndexModel<BsonDocument>(Required(call, 0),
                                new CreateIndexOptions { Unique = options.GetValue("unique", false).ToBoolean(), Name = options.Contains("name") ? options["name"].AsString : null }), cancellationToken: ct);
                            Done(0, Msg.T($"İndeks oluşturuldu: {index}", $"Index created: {index}"));
                            break;
                        }
                        case "dropIndex":
                            await coll.Indexes.DropOneAsync(call.Args[0].AsString, ct);
                            Done(0, Msg.T("İndeks silindi.", "Index dropped."));
                            break;
                        case "getIndexes":
                        {
                            using var cursor = await coll.Indexes.ListAsync(ct);
                            Show(await cursor.ToListAsync(ct));
                            break;
                        }
                        case "drop":
                            await db.DropCollectionAsync(name, ct);
                            Done(0, "Koleksiyon silindi.");
                            break;
                        default:
                            throw new NotSupportedException($".{call.Name}() desteklenmiyor.");
                    }
                }
            }

            result.ElapsedMs = sw.ElapsedMilliseconds;
            if (result.Columns.Count > 0) result.Messages.Add(Msg.T($"{result.RowCount:N0} belge döndü ({Msg.Seconds(result.ElapsedMs)}){(result.Truncated ? " — limit uygulandı" : "")}", $"{result.RowCount:N0} documents returned ({Msg.Seconds(result.ElapsedMs)}){(result.Truncated ? " — limit applied" : "")}"));
            return result;
        }
        catch (Exception ex)
        {
            var cancelled = ct.IsCancellationRequested;
            return new QueryResult { RequestId = requestId, Ok = false, Cancelled = cancelled, ElapsedMs = sw.ElapsedMilliseconds, Error = cancelled ? Msg.T("Sorgu iptal edildi.", "Query cancelled.") : ex.Message };
        }
    }

    // ---- Tablo düzenleme ----

    private static BsonValue ToBson(object? value, BsonType type)
    {
        var v = ReaderHelper.UnwrapJsonValue(value);
        if (v is null or DBNull) return BsonNull.Value;
        var text = Convert.ToString(v, CultureInfo.InvariantCulture) ?? "";
        var inv = CultureInfo.InvariantCulture;
        switch (type)
        {
            case BsonType.String: return text;
            case BsonType.ObjectId: return ObjectId.Parse(text.Trim());
            case BsonType.Int32: return int.TryParse(text, NumberStyles.Integer, inv, out var i) ? i : BsonValue.Create(double.Parse(text, inv));
            case BsonType.Int64: return long.TryParse(text, NumberStyles.Integer, inv, out var l) ? l : BsonValue.Create(double.Parse(text, inv));
            case BsonType.Double: return double.Parse(text, NumberStyles.Float, inv);
            case BsonType.Decimal128: return Decimal128.Parse(text);
            case BsonType.Boolean: return v is bool b ? b : bool.Parse(text);
            case BsonType.DateTime: return new BsonDateTime(DateTime.Parse(text, inv, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal));
            case BsonType.Document:
            case BsonType.Array: return BsonSerializer.Deserialize<BsonValue>(text);
        }
        // tipi bilinmeyen (yeni ya da karışık) alan
        var trimmed = text.Trim();
        if (v is string && (trimmed.StartsWith('{') || trimmed.StartsWith('[') || trimmed.StartsWith("ObjectId(") || trimmed.StartsWith("ISODate(")))
            return BsonSerializer.Deserialize<BsonValue>(trimmed);
        return v switch
        {
            bool flag => flag,
            long n => n is >= int.MinValue and <= int.MaxValue ? (int)n : n,
            decimal or double => Convert.ToDouble(v, inv),
            _ => text,
        };
    }

    /// <summary>Ekrandaki _id metni ObjectId, sayı ya da düz metin olabilir.</summary>
    private static BsonDocument KeyFilter(Dictionary<string, object?> keys)
    {
        var filter = new BsonDocument();
        foreach (var (name, raw) in keys)
        {
            var v = ReaderHelper.UnwrapJsonValue(raw);
            if (v is string s && ObjectId.TryParse(s, out var oid)) filter[name] = new BsonDocument("$in", new BsonArray { oid, s });
            else if (v is string json && json.StartsWith('{')) filter[name] = BsonSerializer.Deserialize<BsonValue>(json);
            else filter[name] = ToBson(raw, BsonType.Undefined);
        }
        return filter;
    }

    public async Task<DataChangesResult> ApplyChangesAsync(ConnectionProfile profile, DataChangesRequest request, bool previewOnly, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        var preview = new StringBuilder();
        var result = new DataChangesResult { Ok = true };
        try
        {
            var coll = Collection(profile, request.Database, request.Table);
            var target = $"db.getCollection(\"{request.Table}\")";
            var types = Fields(await SampleAsync(coll, ct)).ToDictionary(f => f.Name, f => f.Type);
            BsonType TypeOf(string field) => types.GetValueOrDefault(field, BsonType.Undefined);

            // Tüm değerler önce çevrilir: hatalı bir değer yarım kayıt bırakmasın
            var inserts = request.Inserts.Select(row => new BsonDocument(row.Select(kv => new BsonElement(kv.Key, ToBson(kv.Value, TypeOf(kv.Key)))))).ToList();
            var updates = new List<(BsonDocument Filter, BsonDocument Set)>();
            foreach (var upd in request.Updates.Where(u => u.Values.Count > 0))
            {
                var filter = KeyFilter(upd.Keys);
                var current = await coll.Find(filter).FirstOrDefaultAsync(ct);
                var set = new BsonDocument(upd.Values.Select(kv => new BsonElement(kv.Key,
                    ToBson(kv.Value, current != null && current.TryGetValue(kv.Key, out var old) && old.BsonType != BsonType.Null ? old.BsonType : TypeOf(kv.Key)))));
                updates.Add((filter, set));
            }
            var deletes = request.Deletes.Select(KeyFilter).ToList();

            foreach (var doc in inserts) preview.AppendLine($"{target}.insertOne({doc.ToJson(Relaxed)});");
            foreach (var (filter, set) in updates) preview.AppendLine($"{target}.updateOne({filter.ToJson(Relaxed)}, {{ $set: {set.ToJson(Relaxed)} }});");
            foreach (var filter in deletes) preview.AppendLine($"{target}.deleteOne({filter.ToJson(Relaxed)});");
            result.PreviewSql = preview.ToString();
            if (previewOnly) return result;

            foreach (var doc in inserts) { await coll.InsertOneAsync(doc, cancellationToken: ct); result.Inserted++; }
            foreach (var (filter, set) in updates) result.Updated += (int)(await coll.UpdateOneAsync(filter, new BsonDocument("$set", set), cancellationToken: ct)).MatchedCount;
            foreach (var filter in deletes) result.Deleted += (int)(await coll.DeleteOneAsync(filter, ct)).DeletedCount;
            result.ElapsedMs = sw.ElapsedMilliseconds;
            return result;
        }
        catch (Exception ex)
        {
            // işlem (transaction) yok: öncekiler uygulanmış olabilir
            var done = result.Inserted + result.Updated + result.Deleted;
            return new DataChangesResult { Ok = false, ElapsedMs = sw.ElapsedMilliseconds, PreviewSql = preview.ToString(), Error = done > 0 ? Msg.T($"{done} değişiklik uygulandıktan sonra hata: {ex.Message}", $"Error after applying {done} changes: {ex.Message}") : ex.Message };
        }
    }
}
