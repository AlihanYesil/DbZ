using System.Diagnostics;
using System.Text;
using System.Text.Json;
using dbZ.Database;
using dbZ.Models;

namespace dbZ.Services;

public sealed class Job
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "query"; // query | backup
    public string ConnectionId { get; set; } = "";
    public string Database { get; set; } = "";
    public string Sql { get; set; } = "";
    public string Folder { get; set; } = "";
    public string Schedule { get; set; } = ""; // "" | hourly | daily | weekly
    public string Time { get; set; } = "03:00";
}

/// <summary>Kayıtlı işler; zamanlananlar Windows Görev Zamanlayıcı'dan "dbZ.exe --job id" ile çalışır.</summary>
public sealed class JobStore
{
    private static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "dbZ");
    private static readonly string FilePath = Path.Combine(Dir, "jobs.json");
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNameCaseInsensitive = true };

    public List<Job> List()
    {
        try
        {
            return File.Exists(FilePath) ? JsonSerializer.Deserialize<List<Job>>(File.ReadAllText(FilePath), Json) ?? [] : [];
        }
        catch { return []; }
    }

    private void Write(List<Job> jobs)
    {
        Directory.CreateDirectory(Dir);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(jobs, Json));
    }

    public async Task<Job> SaveAsync(Job job)
    {
        if (string.IsNullOrWhiteSpace(job.Name)) throw new ArgumentException("İş adı gerekli.");
        if (string.IsNullOrWhiteSpace(job.Folder)) throw new ArgumentException("Klasör gerekli.");
        if (job.Kind == "query" && string.IsNullOrWhiteSpace(job.Sql)) throw new ArgumentException("Sorgu boş.");
        if (string.IsNullOrEmpty(job.Id)) job.Id = Guid.NewGuid().ToString("N");

        var jobs = List();
        var old = jobs.FirstOrDefault(j => j.Id == job.Id);
        if (job.Schedule != "")
            await SchtasksAsync(ScheduleArguments(job, Environment.ProcessPath!));
        else if (old is { Schedule: not "" })
            await SchtasksAsync(["/Delete", "/TN", TaskName(job.Id), "/F"]);

        jobs.RemoveAll(j => j.Id == job.Id);
        jobs.Add(job);
        Write(jobs);
        return job;
    }

    public async Task DeleteAsync(string id)
    {
        var jobs = List();
        if (jobs.FirstOrDefault(j => j.Id == id) is { Schedule: not "" })
            await SchtasksAsync(["/Delete", "/TN", TaskName(id), "/F"]);
        jobs.RemoveAll(j => j.Id == id);
        Write(jobs);
    }

    private static string TaskName(string id) => $@"dbZ\{id}";

    public static string[] ScheduleArguments(Job job, string exe)
    {
        if (!TimeOnly.TryParse(job.Time, out var time)) throw new ArgumentException("Saat geçersiz.");
        var every = job.Schedule switch
        {
            "hourly" => "HOURLY",
            "daily" => "DAILY",
            "weekly" => "WEEKLY",
            _ => throw new ArgumentException("Zamanlama geçersiz."),
        };
        return ["/Create", "/TN", TaskName(job.Id), "/TR", $"\"{exe}\" --job {job.Id}", "/SC", every, "/ST", time.ToString("HH:mm"), "/F"];
    }

    private static async Task SchtasksAsync(string[] arguments)
    {
        var start = new ProcessStartInfo("schtasks.exe")
        {
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
        };
        foreach (var a in arguments) start.ArgumentList.Add(a);
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEndAsync();
        var error = await process.StandardError.ReadToEndAsync();
        await output;
        await process.WaitForExitAsync();
        if (process.ExitCode != 0) throw new InvalidOperationException("Görev Zamanlayıcı: " + error.Trim());
    }

    /// <summary>İşi çalıştırır, sonucu jobs.log'a yazar ve özet döndürür.</summary>
    public static async Task<string> RunAsync(Job job, ConnectionProfile conn, IDatabaseProvider provider)
    {
        try
        {
            var database = string.IsNullOrWhiteSpace(job.Database) ? conn.Database : job.Database.Trim();
            var stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
            var safe = string.Join("_", job.Name.Split(Path.GetInvalidFileNameChars()));
            using var cts = new CancellationTokenSource(TimeSpan.FromMinutes(60));
            string message;

            if (job.Kind == "backup")
            {
                if (conn.Engine != "mssql") throw new InvalidOperationException("Yedek işi yalnızca SQL Server'da çalışır.");
                // yol sunucudadır
                var path = job.Folder.TrimEnd('\\', '/') + $"\\{safe}-{stamp}.bak";
                var sql = $"BACKUP DATABASE [{database.Replace("]", "]]")}] TO DISK = N'{path.Replace("'", "''")}' WITH INIT";
                var backup = await provider.ExecuteQueryAsync(conn, database, sql, 1, Guid.NewGuid().ToString("N"), cts.Token);
                if (!backup.Ok) throw new InvalidOperationException(backup.Error);
                message = $"Yedek alındı: {path}";
            }
            else
            {
                var result = await provider.ExecuteQueryAsync(conn, database, job.Sql, 1_000_000, Guid.NewGuid().ToString("N"), cts.Token);
                if (!result.Ok) throw new InvalidOperationException(result.Error);
                if (result.Columns.Count == 0)
                    message = "Çalıştırıldı (sonuç kümesi yok).";
                else
                {
                    Directory.CreateDirectory(job.Folder);
                    var path = Path.Combine(job.Folder, $"{safe}-{stamp}.csv");
                    await using var writer = new StreamWriter(path, false, new UTF8Encoding(true));
                    await writer.WriteLineAsync(string.Join(";", result.Columns.Select(c => Csv(c.Name))));
                    foreach (var row in result.Rows)
                        await writer.WriteLineAsync(string.Join(";", row.Select(Csv)));
                    message = $"{result.Rows.Count} satır yazıldı: {path}";
                }
            }
            Log(job, message);
            return message;
        }
        catch (Exception ex)
        {
            Log(job, "HATA: " + ex.Message);
            throw;
        }
    }

    private static string Csv(object? value)
    {
        var text = value switch
        {
            null => "",
            IFormattable f => f.ToString(null, System.Globalization.CultureInfo.InvariantCulture),
            _ => value.ToString() ?? "",
        };
        return text.IndexOfAny([';', '"', '\r', '\n']) >= 0 ? $"\"{text.Replace("\"", "\"\"")}\"" : text;
    }

    private static void Log(Job job, string message)
    {
        try
        {
            Directory.CreateDirectory(Dir);
            File.AppendAllText(Path.Combine(Dir, "jobs.log"), $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {job.Name}: {message}{Environment.NewLine}");
        }
        catch { }
    }
}
