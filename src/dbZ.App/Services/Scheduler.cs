using System.Diagnostics;
using System.Security;

namespace dbZ.Services;

/// <summary>Zamanlanmış işler: Windows Görev Zamanlayıcı, Linux'ta systemd kullanıcı zamanlayıcısı, macOS'ta launchd.</summary>
public static class Scheduler
{
    private static string Home => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    private static string Units => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "systemd", "user");
    private static string Plist(string id) => Path.Combine(Home, "Library", "LaunchAgents", $"{Label(id)}.plist");
    private static string Label(string id) => $"io.github.alihanyesil.dbz.{id}";
    private static string TaskName(string id) => $@"dbZ\{id}";

    public static async Task AddAsync(Job job)
    {
        var exe = Environment.ProcessPath!;
        if (OperatingSystem.IsWindows())
        {
            await RunAsync("schtasks.exe", WindowsArguments(job, exe));
        }
        else if (OperatingSystem.IsMacOS())
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Plist(job.Id))!);
            var plist = LaunchdPlist(job, exe, DateTime.Now.DayOfWeek);
            await RemoveAsync(job.Id);
            File.WriteAllText(Plist(job.Id), plist);
            await RunAsync("/bin/launchctl", ["load", "-w", Plist(job.Id)]);
        }
        else
        {
            var (service, timer) = SystemdUnits(job, exe, DateTime.Now.DayOfWeek);
            Directory.CreateDirectory(Units);
            File.WriteAllText(Path.Combine(Units, $"dbz-{job.Id}.service"), service);
            File.WriteAllText(Path.Combine(Units, $"dbz-{job.Id}.timer"), timer);
            await RunAsync("systemctl", ["--user", "daemon-reload"]);
            await RunAsync("systemctl", ["--user", "enable", $"dbz-{job.Id}.timer"]);
            // saat değiştiyse yenisi geçerli olsun
            await RunAsync("systemctl", ["--user", "restart", $"dbz-{job.Id}.timer"]);
        }
    }

    public static async Task RemoveAsync(string id)
    {
        if (OperatingSystem.IsWindows())
        {
            await RunAsync("schtasks.exe", ["/Delete", "/TN", TaskName(id), "/F"]);
        }
        else if (OperatingSystem.IsMacOS())
        {
            if (!File.Exists(Plist(id))) return;
            await RunAsync("/bin/launchctl", ["unload", "-w", Plist(id)]);
            File.Delete(Plist(id));
        }
        else
        {
            var timer = Path.Combine(Units, $"dbz-{id}.timer");
            if (!File.Exists(timer)) return;
            await RunAsync("systemctl", ["--user", "disable", "--now", $"dbz-{id}.timer"]);
            File.Delete(timer);
            File.Delete(Path.Combine(Units, $"dbz-{id}.service"));
            await RunAsync("systemctl", ["--user", "daemon-reload"]);
        }
    }

    private static TimeOnly TimeOf(Job job) =>
        TimeOnly.TryParse(job.Time, out var time) ? time : throw new ArgumentException(Msg.T("Saat geçersiz.", "Invalid time."));

    private static ArgumentException BadSchedule() => new(Msg.T("Zamanlama geçersiz.", "Invalid schedule."));

    public static string[] WindowsArguments(Job job, string exe)
    {
        var time = TimeOf(job);
        var every = job.Schedule switch
        {
            "hourly" => "HOURLY",
            "daily" => "DAILY",
            "weekly" => "WEEKLY",
            _ => throw BadSchedule(),
        };
        return ["/Create", "/TN", TaskName(job.Id), "/TR", $"\"{exe}\" --job {job.Id}", "/SC", every, "/ST", time.ToString("HH:mm"), "/F"];
    }

    public static (string Service, string Timer) SystemdUnits(Job job, string exe, DayOfWeek today)
    {
        var time = TimeOf(job);
        var when = job.Schedule switch
        {
            "hourly" => $"*-*-* *:{time:mm}:00",
            "daily" => $"*-*-* {time:HH:mm}:00",
            "weekly" => $"{today.ToString()[..3]} *-*-* {time:HH:mm}:00",
            _ => throw BadSchedule(),
        };
        // systemd'de % ve \ özeldir
        var path = exe.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("%", "%%");
        return (
            $"[Unit]\nDescription=dbZ {job.Id}\n\n[Service]\nType=oneshot\nExecStart=\"{path}\" --job {job.Id}\n",
            $"[Unit]\nDescription=dbZ {job.Id}\n\n[Timer]\nOnCalendar={when}\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n");
    }

    public static string LaunchdPlist(Job job, string exe, DayOfWeek today)
    {
        var time = TimeOf(job);
        static string Item(string key, int value) => $"<key>{key}</key><integer>{value}</integer>";
        var when = Item("Minute", time.Minute) + job.Schedule switch
        {
            "hourly" => "",
            "daily" => Item("Hour", time.Hour),
            "weekly" => Item("Hour", time.Hour) + Item("Weekday", (int)today),
            _ => throw BadSchedule(),
        };
        return $"""
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0"><dict>
            <key>Label</key><string>{SecurityElement.Escape(Label(job.Id))}</string>
            <key>ProgramArguments</key><array><string>{SecurityElement.Escape(exe)}</string><string>--job</string><string>{SecurityElement.Escape(job.Id)}</string></array>
            <key>StartCalendarInterval</key><dict>{when}</dict>
            </dict></plist>
            """;
    }

    private static async Task RunAsync(string program, string[] arguments)
    {
        var start = new ProcessStartInfo(program)
        {
            CreateNoWindow = true,
            UseShellExecute = false,
            RedirectStandardError = true,
            RedirectStandardOutput = true,
        };
        foreach (var a in arguments) start.ArgumentList.Add(a);
        Process process;
        try { process = Process.Start(start)!; }
        catch (System.ComponentModel.Win32Exception)
        {
            throw new InvalidOperationException(Msg.T($"Zamanlayıcı bulunamadı: {program}", $"Scheduler not found: {program}"));
        }
        using (process)
        {
            var output = process.StandardOutput.ReadToEndAsync();
            var error = await process.StandardError.ReadToEndAsync();
            await output;
            await process.WaitForExitAsync();
            if (process.ExitCode != 0) throw new InvalidOperationException(Msg.T("Zamanlayıcı: ", "Scheduler: ") + error.Trim());
        }
    }
}
