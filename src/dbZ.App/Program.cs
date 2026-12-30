namespace dbZ;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        // Görev Zamanlayıcı: pencere açmadan tek işi çalıştırıp çıkar
        var at = Array.IndexOf(args, "--job");
        if (at >= 0 && at + 1 < args.Length)
        {
            try
            {
                var router = new Services.RpcRouter((_, _) => { }, (_, _, _) => Task.FromResult(false), () => Task.FromResult<string?>(null));
                Task.Run(() => router.RunJobAsync(args[at + 1])).GetAwaiter().GetResult();
            }
            catch
            {
                Environment.ExitCode = 1; // ayrıntı jobs.log'da
            }
            return;
        }

        ApplicationConfiguration.Initialize();
        var devMode = args.Contains("--dev", StringComparer.OrdinalIgnoreCase);
        OpenFiles.Queue(args); // "dbZ ile aç": açık pencere varsa dosyayı o alır
        var single = SingleInstance.Claim();
        if (single == null) return; // açık olan pencere öne getirildi
        // kurulum sihirbazı ve kaldırıcı, uygulama açıkken dosyaların üstüne yazmasın
        var mutex = new Mutex(false, "dbZ-app");
        var form = new MainForm(devMode);
        single.Attach(form, form.NotifyOpenFiles);
        Application.Run(form);
        mutex.Dispose();
        single.Dispose();
        if (form.PendingInstaller is { } installer)
            System.Diagnostics.Process.Start(installer, "/SILENT /SP- /NORESTART");
    }
}
