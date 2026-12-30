using dbZ.Services;

namespace dbZ;

/// <summary>
/// Windows'tan "dbZ ile aç" denen dosyaların yolları. Klasörde sırada bekler; açık olan pencere de
/// henüz açılmakta olan da aynı yerden alır.
/// </summary>
internal static class OpenFiles
{
    private static readonly string Folder = Path.Combine(AppPaths.Data, "open");

    public static void Queue(IEnumerable<string> args)
    {
        foreach (var arg in args.Where(a => !a.StartsWith("--", StringComparison.Ordinal)))
        {
            try
            {
                var path = Path.GetFullPath(arg);
                Directory.CreateDirectory(Folder);
                // yarım yazılmış kayıt okunmasın: önce başka uzantıyla yazılır
                var entry = Path.Combine(Folder, $"{DateTime.UtcNow.Ticks:D19}-{Guid.NewGuid():N}");
                File.WriteAllText(entry + ".tmp", path);
                File.Move(entry + ".tmp", entry + ".path");
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) { }
        }
    }

    /// <summary>Bekleyen yolları sırasıyla alır; her yol bir kez verilir.</summary>
    public static List<string> Take()
    {
        var paths = new List<string>();
        if (!Directory.Exists(Folder)) return paths;
        foreach (var entry in Directory.GetFiles(Folder, "*.path").Order(StringComparer.Ordinal))
        {
            try
            {
                var path = File.ReadAllText(entry);
                // açılamadan kapanmış bir pencereden kalan eski istek günler sonra karşıya çıkmasın
                var fresh = DateTime.UtcNow - File.GetLastWriteTimeUtc(entry) < TimeSpan.FromMinutes(10);
                File.Delete(entry);
                if (fresh && !paths.Contains(path, StringComparer.OrdinalIgnoreCase)) paths.Add(path);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        }
        return paths;
    }
}
