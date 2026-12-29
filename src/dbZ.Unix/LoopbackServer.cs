using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using dbZ.Services;

namespace dbZ;

/// <summary>
/// Arayüz dosyalarını ve RPC'yi yalnızca bu bilgisayara (127.0.0.1) sunar. WebKit'in mesaj köprüsü büyük sonuçları
/// metin olarak kaçışlayıp betik diye çalıştırdığından yavaştır; HTTP gövdesi doğrudan ayrıştırılır.
/// Veri uçları, sayfaya yalnızca adresin # kısmında verilen anahtarı ister.
/// </summary>
internal sealed class LoopbackServer
{
    // tarayıcı motoru sunucu başına 6 bağlantı açar; uzun sorgular "iptal" isteğini tıkamasın diye beklemeye alınır
    private static readonly TimeSpan Patience = TimeSpan.FromMilliseconds(500);

    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    private readonly RpcRouter _router;
    private readonly Func<string, JsonElement, Task<object?>?> _own;
    private readonly HttpListener _listener;
    private readonly string _root = Path.Combine(AppContext.BaseDirectory, "wwwroot");
    private readonly string _host;
    private readonly byte[] _key;
    private readonly ConcurrentDictionary<string, byte[]> _late = new();
    private readonly ConcurrentDictionary<string, string> _files = new();
    private readonly Channel<string> _events = Channel.CreateUnbounded<string>();
    private CancellationTokenSource _poll = new();

    public string Url { get; }

    public LoopbackServer(RpcRouter router, Func<string, JsonElement, Task<object?>?> own)
    {
        _router = router;
        _own = own;
        (_listener, var port) = Listen();
        _host = $"127.0.0.1:{port}";
        var key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        _key = Encoding.ASCII.GetBytes(key);
        Url = $"http://{_host}/#k={key}";
        _ = Task.Run(AcceptAsync);
    }

    // sekmeler ve tema adrese (porta) bağlı saklandığı için port her açılışta aynı kalmalı
    private static (HttpListener, int) Listen()
    {
        var file = Path.Combine(AppPaths.Data, "port");
        var first = File.Exists(file) && int.TryParse(File.ReadAllText(file), out var saved) && saved is >= 20000 and < 30000
            ? saved
            : RandomNumberGenerator.GetInt32(20000, 29900);
        for (var port = first; ; port++)
        {
            var listener = new HttpListener { Prefixes = { $"http://127.0.0.1:{port}/" }, IgnoreWriteExceptions = true };
            try
            {
                listener.Start();
                if (!File.Exists(file)) File.WriteAllText(file, port.ToString());
                return (listener, port);
            }
            catch (HttpListenerException) when (port < first + 50)
            {
                listener.Close(); // ikinci pencere ya da başka program: sıradaki port
            }
        }
    }

    private async Task AcceptAsync()
    {
        while (true)
        {
            var context = await _listener.GetContextAsync();
            _ = Task.Run(() => HandleAsync(context));
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        var (request, response) = (context.Request, context.Response);
        try
        {
            // Host denetimi: başka bir adın bu bilgisayara çözülmesiyle (DNS rebinding) gelinmesin
            if (request.UserHostName != _host) { response.StatusCode = 403; return; }
            var path = request.Url!.AbsolutePath;
            if (path is "/rpc" or "/events" || path.StartsWith("/late/") || path.StartsWith("/file/"))
            {
                var given = Encoding.ASCII.GetBytes(request.Headers["X-dbZ-Key"] ?? "");
                if (!CryptographicOperations.FixedTimeEquals(given, _key)) { response.StatusCode = 403; return; }
                if (path == "/rpc") await RpcAsync(request, response);
                else if (path == "/events") await EventsAsync(response);
                else if (path.StartsWith("/late/"))
                {
                    if (_late.TryRemove(path["/late/".Length..], out var body)) await WriteAsync(response, body, "application/json");
                    else response.StatusCode = 404;
                }
                else await FileAsync(path["/file/".Length..], request, response);
            }
            else await StaticAsync(path, request, response);
        }
        catch (Exception e)
        {
            try { response.StatusCode = 500; await WriteAsync(response, Encoding.UTF8.GetBytes(e.Message), "text/plain; charset=utf-8"); }
            catch { }
        }
        finally
        {
            try { response.Close(); } catch { }
        }
    }

    private async Task RpcAsync(HttpListenerRequest request, HttpListenerResponse response)
    {
        using var doc = await JsonDocument.ParseAsync(request.InputStream);
        var root = doc.RootElement;
        var id = root.GetProperty("id").GetString()!;
        var method = root.GetProperty("method").GetString()!;
        JsonElement? parameters = root.TryGetProperty("params", out var p) ? p.Clone() : null;

        var work = Task.Run(() => AnswerAsync(id, method, parameters));
        if (await Task.WhenAny(work, Task.Delay(Patience)) == work)
        {
            await WriteAsync(response, await work, "application/json");
            return;
        }
        response.StatusCode = 202;
        _ = work.ContinueWith(done =>
        {
            _late[id] = done.Result;
            Notify("ready:" + id);
        }, TaskContinuationOptions.OnlyOnRanToCompletion);
    }

    /// <summary>
    /// Sayfaya haber. Photino'nun SendWebMessage'ı sayfa yanıtlayana kadar pencereyi kilitler; bu yüzden sayfanın
    /// açık tuttuğu istekle gider.
    /// </summary>
    public void Notify(string message) => _events.Writer.TryWrite(message);

    private async Task EventsAsync(HttpListenerResponse response)
    {
        // yenilenen sayfanın yarım kalan isteği haberi kapmasın
        var mine = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        Interlocked.Exchange(ref _poll, mine).Cancel();
        var messages = new List<string>();
        try
        {
            messages.Add(await _events.Reader.ReadAsync(mine.Token));
            while (_events.Reader.TryRead(out var next)) messages.Add(next);
        }
        catch (OperationCanceledException) { }
        await WriteAsync(response, JsonSerializer.SerializeToUtf8Bytes(messages), "application/json");
    }

    private async Task<byte[]> AnswerAsync(string id, string method, JsonElement? parameters)
    {
        try
        {
            var data = await (_own(method, parameters ?? default) ?? _router.DispatchAsync(method, parameters));
            return JsonSerializer.SerializeToUtf8Bytes(new { id, ok = true, data }, Json);
        }
        catch (Exception e)
        {
            return JsonSerializer.SerializeToUtf8Bytes(new { id, ok = false, error = e.Message }, Json);
        }
    }

    /// <summary>Kullanıcının yerel pencerede seçtiği dosya için sayfaya verilecek geçici kimlik; yol sayfadan alınmaz.</summary>
    public string Grant(string path)
    {
        var id = Guid.NewGuid().ToString("N");
        _files[id] = path;
        return id;
    }

    private async Task FileAsync(string id, HttpListenerRequest request, HttpListenerResponse response)
    {
        if (!_files.TryGetValue(id, out var path)) { response.StatusCode = 404; return; }
        if (request.HttpMethod == "GET") { await WriteAsync(response, await File.ReadAllBytesAsync(path), "application/octet-stream"); return; }
        await using var file = File.Create(path);
        await request.InputStream.CopyToAsync(file);
    }

    private async Task StaticAsync(string path, HttpListenerRequest request, HttpListenerResponse response)
    {
        if (path == "/")
        {
            path = "/index.html";
            _late.Clear(); // sayfa yenilendi: bekleyen yanıtların ve haberlerin sahibi kalmadı
            while (_events.Reader.TryRead(out _)) { }
        }
        var file = Path.GetFullPath(Path.Combine(_root, Uri.UnescapeDataString(path).TrimStart('/')));
        if (request.HttpMethod != "GET" || !file.StartsWith(_root + Path.DirectorySeparatorChar, StringComparison.Ordinal) || !File.Exists(file))
        {
            response.StatusCode = 404;
            return;
        }
        response.Headers["Cache-Control"] = path.StartsWith("/assets/") ? "max-age=31536000, immutable" : "no-cache";
        await WriteAsync(response, await File.ReadAllBytesAsync(file), Path.GetExtension(file) switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".ico" => "image/x-icon",
            ".woff2" => "font/woff2",
            _ => "application/octet-stream",
        });
    }

    // büyük sonuçtan sonra .NET belleği kendiliğinden geri vermez; sorgular durulunca bir kez toplanır
    private static readonly Timer Trim = new(_ => GC.Collect(2, GCCollectionMode.Aggressive, true, true));

    private static async Task WriteAsync(HttpListenerResponse response, byte[] body, string type)
    {
        response.ContentType = type;
        response.ContentLength64 = body.Length;
        await response.OutputStream.WriteAsync(body);
        if (body.Length > 4_000_000) Trim.Change(1500, Timeout.Infinite);
    }
}
