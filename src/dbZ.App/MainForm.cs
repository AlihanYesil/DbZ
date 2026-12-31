using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using dbZ.Services;

namespace dbZ;

public sealed class MainForm : Form
{
    private readonly WebView2 _webView;
    private readonly RpcRouter _router;
    private readonly bool _devMode;
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    };

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private const int DwmwaUseImmersiveDarkMode = 20;
    private const int DwmwaCaptionColor = 35;
    private const int DwmwaTextColor = 36;

    public MainForm(bool devMode)
    {
        _devMode = devMode;
        Text = "dbZ";
        Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!);
        Size = new Size(1460, 900);
        MinimumSize = new Size(980, 620);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(12, 14, 19);

        _router = new RpcRouter(
            onThemeChanged: (dark, caption) => BeginInvoke(() => ApplyWindowTheme(dark, caption)),
            saveFileAsync: SaveFileDialogAsync,
            pickFileAsync: PickDatabaseFileAsync,
            // pencere kapanınca Program kurulumu başlatır; kaydedilmemiş iş varsa önce sorulur
            installUpdate: path => BeginInvoke(() =>
            {
                PendingInstaller = path;
                Close();
            })
        );

        _webView = new WebView2
        {
            Dock = DockStyle.Fill,
            DefaultBackgroundColor = Color.FromArgb(12, 14, 19),
        };
        Controls.Add(_webView);

        Load += async (_, _) => await InitWebViewAsync();
        FormClosing += ConfirmCloseAsync;
        HandleCreated += (_, _) => ApplyWindowTheme(true);
    }

    private bool _closeConfirmed;

    /// <summary>Uygulama kapandıktan sonra çalıştırılacak güncelleme kurulumu.</summary>
    public string? PendingInstaller { get; private set; }

    // Kaydedilmemiş satır değişikliği ya da açık işlem varsa kapatmadan sorulur
    private async void ConfirmCloseAsync(object? sender, FormClosingEventArgs e)
    {
        if (_closeConfirmed || _webView.CoreWebView2 == null || e.CloseReason == CloseReason.WindowsShutDown) return;
        e.Cancel = true;
        var pending = false;
        try
        {
            var check = _webView.CoreWebView2.ExecuteScriptAsync("!!document.querySelector('[data-pending-changes],[data-open-transaction]')");
            // yanıt vermeyen sayfa pencereyi kilitlemesin
            if (await Task.WhenAny(check, Task.Delay(2000)) == check) pending = await check == "true";
        }
        catch { }
        if (pending && MessageBox.Show(this, Msg.T("Kaydedilmemiş sorgu, değişiklik ya da açık işlem var. Kapatılırsa kaybolur.\n\nYine de kapatılsın mı?", "There are unsaved queries, unsaved changes or an open transaction. They are lost if you close.\n\nClose anyway?"),
                "dbZ", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
        {
            PendingInstaller = null; // kullanıcı kapatmaktan vazgeçti
            return;
        }
        _closeConfirmed = true;
        BeginInvoke(Close);
    }

    private void ApplyWindowTheme(bool dark, string? caption = null)
    {
        try
        {
            int useDark = dark ? 1 : 0;
            DwmSetWindowAttribute(Handle, DwmwaUseImmersiveDarkMode, ref useDark, sizeof(int));

            var back = caption is { Length: 7 } ? ColorTranslator.FromHtml(caption) : dark ? Color.FromArgb(12, 14, 19) : Color.FromArgb(248, 250, 252);
            // COLORREF is 0x00BBGGRR
            int captionColor = ColorTranslator.ToWin32(back);
            int textColor = dark ? 0x00F4F1ED : 0x001F1812;
            DwmSetWindowAttribute(Handle, DwmwaCaptionColor, ref captionColor, sizeof(int));
            DwmSetWindowAttribute(Handle, DwmwaTextColor, ref textColor, sizeof(int));

            BackColor = back;
            _webView.DefaultBackgroundColor = BackColor;
        }
        catch { }
    }

    private Task<string?> PickDatabaseFileAsync()
    {
        var tcs = new TaskCompletionSource<string?>();
        BeginInvoke(() =>
        {
            try
            {
                using var dlg = new OpenFileDialog
                {
                    Title = Msg.T("Dosya seç", "Select file"),
                    Filter = Msg.T("SQLite (*.db;*.sqlite;*.sqlite3;*.db3)|*.db;*.sqlite;*.sqlite3;*.db3|Tüm Dosyalar (*.*)|*.*", "SQLite (*.db;*.sqlite;*.sqlite3;*.db3)|*.db;*.sqlite;*.sqlite3;*.db3|All Files (*.*)|*.*"),
                };
                tcs.SetResult(dlg.ShowDialog(this) == DialogResult.OK ? dlg.FileName : null);
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
        });
        return tcs.Task;
    }

    private Task<bool> SaveFileDialogAsync(string defaultFileName, string content, string filter)
    {
        var tcs = new TaskCompletionSource<bool>();
        BeginInvoke(() =>
        {
            try
            {
                using var dlg = new SaveFileDialog
                {
                    FileName = defaultFileName,
                    Filter = filter,
                    OverwritePrompt = true,
                };
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    File.WriteAllText(dlg.FileName, content, new UTF8Encoding(false));
                    tcs.SetResult(true);
                }
                else
                {
                    tcs.SetResult(false);
                }
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
        });
        return tcs.Task;
    }

    private async Task InitWebViewAsync()
    {
        try
        {
            var userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "dbZ",
                "WebView2"
            );
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await _webView.EnsureCoreWebView2Async(env);

            var settings = _webView.CoreWebView2.Settings;
            settings.IsStatusBarEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.IsZoomControlEnabled = true;
            settings.AreDevToolsEnabled = _devMode;

            _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
            _webView.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true;
            // .sql dosyasını kullanıcı pencereden seçip "Kaydet" der; ayrıca yazma izni sorulmaz
            _webView.CoreWebView2.PermissionRequested += (_, e) =>
            {
                var own = e.Uri.StartsWith("https://dbz.local/", StringComparison.Ordinal) || (_devMode && e.Uri.StartsWith("http://localhost:5173/", StringComparison.Ordinal));
                if (own && e.PermissionKind == CoreWebView2PermissionKind.FileReadWrite) e.State = CoreWebView2PermissionState.Allow;
            };

            if (_devMode)
            {
                _webView.CoreWebView2.Navigate("http://localhost:5173");
                return;
            }

            var wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            if (!Directory.Exists(wwwroot))
            {
                var fallback = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "ui", "dist"));
                if (Directory.Exists(fallback)) wwwroot = fallback;
            }

            if (!Directory.Exists(wwwroot))
            {
                _webView.CoreWebView2.NavigateToString("""
                    <html><body style="background:#0c0e13;color:#e2e8f0;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
                    <div style="text-align:center"><h2>dbZ arayüzü derlenmemiş</h2><p>Lütfen <code>ui</code> klasöründe <code>npm run build</code> çalıştırın.</p></div>
                    </body></html>
                    """);
                return;
            }

            _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                "dbz.local",
                wwwroot,
                CoreWebView2HostResourceAccessKind.Allow
            );
            _webView.CoreWebView2.Navigate("https://dbz.local/index.html");
        }
        catch (Exception ex)
        {
            MessageBox.Show(Msg.T($"WebView2 başlatılamadı:\n{ex.Message}", $"WebView2 could not start:\n{ex.Message}"), "dbZ", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var raw = e.TryGetWebMessageAsString();
        if (string.IsNullOrEmpty(raw)) return;

        _ = Task.Run(async () =>
        {
            string? id = null;
            try
            {
                using var doc = JsonDocument.Parse(raw);
                var root = doc.RootElement;
                id = root.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                var method = root.TryGetProperty("method", out var mEl) ? mEl.GetString() : null;
                JsonElement? paramsEl = root.TryGetProperty("params", out var pEl) ? pEl.Clone() : null;

                if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(method)) return;

                if (method == "app.openFiles")
                {
                    SendOpenFiles(id);
                    return;
                }

                var data = await _router.DispatchAsync(method, paramsEl);
                PostResponse(new { id, ok = true, data });
            }
            catch (Exception ex)
            {
                if (!string.IsNullOrEmpty(id))
                    PostResponse(new { id, ok = false, error = ex.Message });
            }
        });
    }

    /// <summary>Sayfaya bekleyen dosya olduğunu haber verir; sayfa daha açılmadıysa açılınca kendisi sorar.</summary>
    public void NotifyOpenFiles() => PostResponse(new { @event = "openFiles" });

    // Sayfaya dosyanın kendisi (okuma ve yazma izniyle) verilir: Ctrl+S aynı dosyaya kaydeder
    private void SendOpenFiles(string id) => BeginInvoke(() =>
    {
        if (IsDisposed || _webView.CoreWebView2 is not { } view) return;
        var handles = new List<object>();
        var files = new List<object>();
        foreach (var path in OpenFiles.Take())
        {
            string? error = null;
            try
            {
                if (!File.Exists(path)) error = Msg.T("Dosya bulunamadı.", "File not found.");
                else handles.Add(view.Environment.CreateWebFileSystemFileHandle(path, CoreWebView2FileSystemHandlePermission.ReadWrite));
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }
            files.Add(new { path, name = Path.GetFileName(path), error });
        }
        var json = JsonSerializer.Serialize(new { id, ok = true, data = files }, JsonOpts);
        if (handles.Count > 0) view.PostWebMessageAsJson(json, handles);
        else view.PostWebMessageAsJson(json);
    });

    private void PostResponse(object payload)
    {
        var json = JsonSerializer.Serialize(payload, JsonOpts);
        if (IsDisposed || !IsHandleCreated) return;
        BeginInvoke(() =>
        {
            try
            {
                if (!IsDisposed && _webView.CoreWebView2 != null)
                    _webView.CoreWebView2.PostWebMessageAsString(json);
            }
            catch { }
        });
    }
}
