namespace dbZ;

/// <summary>Arayüze ve pencerelere giden mesajların dili. Dil arayüzde seçilir ve dosyada saklanır.</summary>
public static class Msg
{
    private static readonly string File = Path.Combine(Services.AppPaths.Data, "language.txt");

    private static bool _english = Read();

    public static string T(string turkish, string english) => _english ? english : turkish;

    public static void SetLanguage(string? language)
    {
        _english = language == "en";
        System.IO.File.WriteAllText(File, _english ? "en" : "tr");
    }

    private static bool Read()
    {
        try { return System.IO.File.ReadAllText(File).Trim() == "en"; }
        catch { return false; }
    }

    /// <summary>Süre saniye olarak: "0,009 sn", "157,1 sn".</summary>
    public static string Seconds(long ms)
    {
        var text = (ms / 1000.0).ToString(ms < 10_000 ? "0.###" : "0.0", System.Globalization.CultureInfo.InvariantCulture);
        return T($"{text.Replace('.', ',')} sn", $"{text} s");
    }

    public static string Rows(int count, long ms, bool truncated) => T(
        $"{count:N0} satır döndü ({Seconds(ms)}){(truncated ? " — limit uygulandı" : "")}",
        $"{count:N0} rows returned ({Seconds(ms)}){(truncated ? " — limit applied" : "")}");

    public static string Done(long ms, long affected) => T(
        $"Komut başarıyla çalıştırıldı ({Seconds(ms)}){(affected >= 0 ? $" • {affected:N0} satır etkilendi" : "")}",
        $"Command completed ({Seconds(ms)}){(affected >= 0 ? $" • {affected:N0} rows affected" : "")}");
}
