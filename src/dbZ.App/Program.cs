namespace dbZ;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var devMode = args.Contains("--dev", StringComparer.OrdinalIgnoreCase);
        Application.Run(new MainForm(devMode));
    }
}
