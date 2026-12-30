using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;

namespace dbZ.Services;

public sealed record UpdateInfo(string Current, string? Latest, bool Available, string Notes, bool Installable);

/// <summary>GitHub Releases üzerinden sürüm denetimi ve kurulum dosyasını indirme.</summary>
public sealed class Updater
{
    private const string Repository = "AlihanYesil/DbZ";
    private const string Api = $"https://api.github.com/repos/{Repository}/releases/latest";
    private const string Downloads = $"https://github.com/{Repository}/releases/download/";
    private const string Releases = $"https://github.com/{Repository}/releases";

    private static readonly HttpClient Http = CreateClient();

    public static Version Current { get; } = Four(Assembly.GetExecutingAssembly().GetName().Version ?? new Version(0, 0));

    // kurulum sihirbazıyla kurulmuş kopyada kaldırıcı bulunur; taşınabilir kopya kendini güncellemez
    private static bool Installed => File.Exists(Path.Combine(AppContext.BaseDirectory, "unins000.exe"));

    private sealed record Release(Version Version, string Notes, string? Url, string? Digest, bool Ready);

    // Mac paketleri yayından sonra eklenir; dosyası gelmeden Mac'te "yeni sürüm" denmesin
    private static readonly string? MacPackage = OperatingSystem.IsMacOS()
        ? $"-macos-{(RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64")}.dmg"
        : null;

    private static HttpClient CreateClient()
    {
        var client = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        client.DefaultRequestHeaders.UserAgent.ParseAdd("dbZ-updater");
        client.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        return client;
    }

    // "1.0.1" ile "1.0.1.0" aynı sürüm sayılsın
    private static Version Four(Version v) => new(v.Major, v.Minor, Math.Max(v.Build, 0), Math.Max(v.Revision, 0));

    private static async Task<Release?> LatestAsync()
    {
        using var response = await Http.GetAsync(Api);
        if (response.StatusCode == HttpStatusCode.NotFound) return null; // henüz yayımlanmış sürüm yok
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = doc.RootElement;
        if (!Version.TryParse(root.GetProperty("tag_name").GetString()?.TrimStart('v', 'V'), out var version)) return null;
        var notes = root.TryGetProperty("body", out var body) ? body.GetString() ?? "" : "";
        string? url = null, digest = null;
        var ready = MacPackage == null;
        foreach (var asset in root.GetProperty("assets").EnumerateArray())
        {
            var name = asset.GetProperty("name").GetString() ?? "";
            if (MacPackage != null && name.EndsWith(MacPackage, StringComparison.OrdinalIgnoreCase)) ready = true;
            if (!name.StartsWith("dbZ-Setup-", StringComparison.OrdinalIgnoreCase) || !name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) continue;
            url = asset.GetProperty("browser_download_url").GetString();
            digest = asset.TryGetProperty("digest", out var d) ? d.GetString() : null;
        }
        return new Release(Four(version), notes, url, digest, ready);
    }

    public async Task<UpdateInfo> CheckAsync()
    {
        var release = await LatestAsync();
        var available = release is { Ready: true } && release.Version > Current;
        return new UpdateInfo(
            Current.ToString(),
            release?.Version.ToString(),
            available,
            release?.Notes ?? "",
            available && Installed && release!.Url != null && release.Digest != null);
    }

    /// <summary>Kurulum dosyasını indirir ve GitHub'ın verdiği SHA-256 ile doğrular.</summary>
    public async Task<string> DownloadAsync()
    {
        var release = await LatestAsync();
        if (release?.Url == null || release.Digest == null || release.Version <= Current || !release.Url.StartsWith(Downloads, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException(Msg.T("İndirilecek güncelleme bulunamadı.", "No update to download."));

        var folder = Path.Combine(Path.GetTempPath(), "dbZ-update");
        Directory.CreateDirectory(folder);
        var file = Path.Combine(folder, $"dbZ-Setup-{release.Version}.exe");
        await using (var source = await Http.GetStreamAsync(release.Url))
        await using (var target = File.Create(file))
            await source.CopyToAsync(target);

        string hash;
        await using (var stream = File.OpenRead(file))
            hash = "sha256:" + Convert.ToHexString(await SHA256.HashDataAsync(stream));
        if (!hash.Equals(release.Digest, StringComparison.OrdinalIgnoreCase))
        {
            File.Delete(file);
            throw new InvalidOperationException(Msg.T("İndirilen dosya doğrulanamadı; güncelleme iptal edildi.", "The downloaded file failed verification; update cancelled."));
        }
        return file;
    }

    public static void OpenReleasesPage() => Process.Start(new ProcessStartInfo(Releases) { UseShellExecute = true });
}
