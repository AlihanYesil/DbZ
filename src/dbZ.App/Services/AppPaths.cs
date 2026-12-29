namespace dbZ.Services;

/// <summary>Kullanıcı verisinin klasörü: Windows'ta %APPDATA%\dbZ, Linux'ta ~/.config/dbZ, macOS'ta ~/Library/Application Support/dbZ.</summary>
public static class AppPaths
{
    public static string Root { get; } = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData, Environment.SpecialFolderOption.Create);

    public static string Data { get; } = CreateData();

    private static string CreateData()
    {
        var path = Path.Combine(Root, "dbZ");
        // bağlantı bilgilerini aynı bilgisayardaki başka kullanıcılar okuyamasın
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(path);
        else
        {
            const UnixFileMode owner = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
            Directory.CreateDirectory(path, owner);
            File.SetUnixFileMode(path, owner);
        }
        return path;
    }
}
