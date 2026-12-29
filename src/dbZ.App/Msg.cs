namespace dbZ;

/// <summary>Arayüze ve pencerelere giden mesajların dili. Dil arayüzde seçilir ve dosyada saklanır.</summary>
public static class Msg
{
    private static readonly string File = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "dbZ", "language.txt");

    private static bool _english = Read();

    public static string T(string turkish, string english) => _english ? english : turkish;

    public static void SetLanguage(string? language)
    {
        _english = language == "en";
        Directory.CreateDirectory(Path.GetDirectoryName(File)!);
        System.IO.File.WriteAllText(File, _english ? "en" : "tr");
    }

    private static bool Read()
    {
        try { return System.IO.File.ReadAllText(File).Trim() == "en"; }
        catch { return false; }
    }

    public static string Rows(int count, long ms, bool truncated) => T(
        $"{count:N0} satır döndü ({ms} ms){(truncated ? " — limit uygulandı" : "")}",
        $"{count:N0} rows returned ({ms} ms){(truncated ? " — limit applied" : "")}");

    public static string Done(long ms, long affected) => T(
        $"Komut başarıyla çalıştırıldı ({ms} ms){(affected >= 0 ? $" • {affected:N0} satır etkilendi" : "")}",
        $"Command completed ({ms} ms){(affected >= 0 ? $" • {affected:N0} rows affected" : "")}");
}
