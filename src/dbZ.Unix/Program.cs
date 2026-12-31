using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using dbZ.Services;
using Photino.NET;

namespace dbZ;

internal static class Program
{
    private static PhotinoWindow _window = null!;
    private static LoopbackServer _server = null!;
    private static bool _closing;

    [DllImport("libc", SetLastError = true)]
    private static extern int setenv(string name, string value, int overwrite);

    [STAThread]
    private static int Main(string[] args)
    {
        // zamanlanmış iş: pencere açmadan çalıştırıp çıkar
        var at = Array.IndexOf(args, "--job");
        if (at >= 0 && at + 1 < args.Length)
        {
            try
            {
                var router = new RpcRouter((_, _) => { }, (_, _, _) => Task.FromResult(false), () => Task.FromResult<string?>(null));
                router.RunJobAsync(args[at + 1]).GetAwaiter().GetResult();
                return 0;
            }
            catch
            {
                return 1; // ayrıntı jobs.log'da
            }
        }

        // WebKitGTK'nın GPU yolu, ekran kartı yoksa (sanal makine, uzak masaüstü) işlemciyle taklit edilir: ölçümde kaydırma
        // 39 kare/sn iken kapatınca 60. NVIDIA'nın kapalı sürücüsünde ise boş pencere gösterebiliyor.
        // .NET'in SetEnvironmentVariable'ı yerel kütüphanelere yansımaz; setenv gerekir.
        if (OperatingSystem.IsLinux() && (File.Exists("/proc/driver/nvidia/version") || !HasGpu()))
            _ = setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1", 0);

        try
        {
            return Run();
        }
        catch (DllNotFoundException e) when (OperatingSystem.IsLinux())
        {
            Console.Error.WriteLine(Msg.T(
                "dbZ açılamadı: WebKitGTK bulunamadı. Kurun:\n  Debian/Ubuntu: sudo apt install libwebkit2gtk-4.1-0 libnotify4\n  Fedora: sudo dnf install webkit2gtk4.1 libnotify\n  Arch: sudo pacman -S webkit2gtk-4.1 libnotify\n\n",
                "dbZ could not start: WebKitGTK is missing. Install it:\n  Debian/Ubuntu: sudo apt install libwebkit2gtk-4.1-0 libnotify4\n  Fedora: sudo dnf install webkit2gtk4.1 libnotify\n  Arch: sudo pacman -S webkit2gtk-4.1 libnotify\n\n") + e.Message);
            return 1;
        }
    }

    private static bool HasGpu() => Directory.Exists("/dev/dri") && Directory.EnumerateFiles("/dev/dri", "renderD*").Any();

    private static bool _focused;

    private static int Run()
    {
        var router = new RpcRouter((_, _) => { }, SaveTextAsync, () => OpenAsync(Msg.T("Tüm Dosyalar", "All Files"), ["*"]));
        _server = new LoopbackServer(router, OwnMethod);

        _window = new PhotinoWindow()
            .SetLogVerbosity(0)
            .SetUserAgent("")
            .SetTitle("dbZ")
            .SetUseOsDefaultSize(false)
            .SetSize(new Size(1460, 900))
            .SetMinSize(980, 620)
            .Center()
            .SetContextMenuEnabled(false)
            .SetDevToolsEnabled(false)
            .SetJavascriptClipboardAccessEnabled(true)
            .RegisterWindowClosingHandler((_, _) => ConfirmClose());
        if (OperatingSystem.IsLinux()) _window.SetIconFile(Path.Combine(AppContext.BaseDirectory, "dbZ.png"));
        else if (OperatingSystem.IsMacOS()) _window.RegisterWindowCreatedHandler((_, _) => MacApp.OnQuit(ConfirmClose));
        _window.Load(new Uri(_server.Url));
        _window.WaitForClose();
        return 0;
    }

    // Kaydedilmemiş değişiklik olup olmadığını sayfa bilir: kapanış ertelenip sorulur, yanıt "app.close" ile gelir
    private static bool ConfirmClose()
    {
        if (_closing) return false;
        _asked = 1;
        _server.Notify("closing");
        _ = Task.Delay(2000).ContinueWith(_ =>
        {
            // sayfa yanıt vermiyorsa (donmuş ya da meşgul) kayıp olabileceği varsayılıp yine sorulur
            if (Interlocked.Exchange(ref _asked, 0) == 1) _ = CloseAsync(true);
        });
        return true;
    }

    private static int _asked;

    private static void Close() => _window.Invoke(() =>
    {
        _closing = true;
        _window.Close();
    });

    /// <summary>Pencereye özgü komutlar; null dönerse ortak yönlendirici çalışır.</summary>
    private static Task<object?>? OwnMethod(string method, JsonElement p)
    {
        switch (method)
        {
            case "app.close":
                Interlocked.Exchange(ref _asked, 0);
                return CloseAsync(p.GetProperty("pending").GetBoolean());
            case "app.setLanguage" when !_focused: // sayfanın ilk isteği
                _focused = true;
                _window.Invoke(FileDialogs.FocusPage);
                return null;
            case "file.savePath":
                return GrantAsync(SaveAsync(p.GetProperty("name").GetString()!, Description(p), Extensions(p)));
            case "file.openPath":
                return GrantAsync(OpenAsync(Description(p), Extensions(p)));
            default:
                return null;
        }
    }

    private static async Task<object?> CloseAsync(bool pending)
    {
        if (!pending || await OnWindow(() => _window.ShowMessage("dbZ", Msg.T(
                "Kaydedilmemiş sorgu, değişiklik ya da açık işlem var. Kapatılırsa kaybolur. Yine de kapatılsın mı?",
                "There are unsaved queries, unsaved changes or an open transaction. They are lost if you close. Close anyway?"),
                PhotinoDialogButtons.YesNo, PhotinoDialogIcon.Warning)) == PhotinoDialogResult.Yes)
            Close();
        return null;
    }

    private static async Task<object?> GrantAsync(Task<string?> dialog) =>
        await dialog is { } path ? new { id = _server.Grant(path), name = Path.GetFileName(path) } : null;

    private static string Description(JsonElement p) => p.GetProperty("description").GetString()!;

    private static string[] Extensions(JsonElement p) =>
        p.GetProperty("extensions").EnumerateArray().Select(x => x.GetString()!.TrimStart('.')).ToArray();

    private static Task<T> OnWindow<T>(Func<T> action)
    {
        var done = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Run()
        {
            try { done.SetResult(action()); }
            catch (Exception e) { done.SetException(e); }
        }
        if (OperatingSystem.IsMacOS()) MacApp.Run(Run);
        else _window.Invoke(Run);
        return done.Task;
    }

    private static Task<string?> OpenAsync(string description, string[] extensions) =>
        OnWindow(() => FileDialogs.Open(Msg.T("Dosya seç", "Select file"), description, extensions));

    private static Task<string?> SaveAsync(string name, string description, string[] extensions) => OnWindow(() =>
    {
        var path = FileDialogs.Save(Msg.T("Kaydet", "Save"), name, description, extensions);
        // Linux penceresi uzantı eklemez
        if (path == null || Path.HasExtension(path)) return path;
        path += Path.GetExtension(name);
        return File.Exists(path) ? throw new IOException(Msg.T($"Dosya zaten var: {path}", $"File already exists: {path}")) : path;
    });

    private static async Task<bool> SaveTextAsync(string name, string content, string filter)
    {
        var extension = Path.GetExtension(name).TrimStart('.');
        var path = await SaveAsync(name, filter.Split('|')[0], [extension.Length > 0 ? extension : "*"]);
        if (path == null) return false;
        await File.WriteAllTextAsync(path, content, new UTF8Encoding(false));
        return true;
    }
}
