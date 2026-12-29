using System.Collections.Concurrent;
using dbZ.Models;
using Renci.SshNet;
using Renci.SshNet.Common;

namespace dbZ.Services;

/// <summary>SSH üzerinden yerel port yönlendirme. Bağlantı başına tek tünel açık tutulur.</summary>
public sealed class SshTunnels : IDisposable
{
    private sealed record Tunnel(string Settings, SshClient Client, ForwardedPortLocal Port, string HostKey) : IDisposable
    {
        public bool Alive => Client.IsConnected && Port.IsStarted;

        public void Dispose()
        {
            try { Port.Stop(); } catch { }
            try { Client.Dispose(); } catch { }
        }
    }

    private readonly ConcurrentDictionary<string, Tunnel> _open = new();
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _locks = new();

    /// <summary>
    /// SSH kullanan profil için tüneli açar ve 127.0.0.1'deki ucu gösteren bir kopya döndürür.
    /// onHostKey: sunucu anahtarı ilk kez görüldüğünde çağrılır.
    /// </summary>
    public async Task<ConnectionProfile> ApplyAsync(ConnectionProfile profile, Action<string>? onHostKey, CancellationToken ct)
    {
        if (!profile.UseSsh || profile.Engine == "sqlite") return profile;
        if (profile.Host.Contains('\\'))
            throw new InvalidOperationException(Msg.T("SSH tünelinde \"sunucu\\instance\" adı kullanılamaz; sunucu adını ve port numarasını yazın.", "A \"server\\instance\" name cannot be used with an SSH tunnel; enter the server name and port number."));

        // kaydedilmemiş (test) profiller birbirine karışmasın
        var key = string.IsNullOrEmpty(profile.Id) ? "test" : profile.Id;
        var settings = string.Join('\u0001', profile.SshHost, profile.SshPort, profile.SshUser, profile.SshPassword,
            profile.SshKeyPath, profile.SshHostKey, profile.Host, profile.Port);

        var gate = _locks.GetOrAdd(key, _ => new SemaphoreSlim(1));
        await gate.WaitAsync(ct);
        try
        {
            if (!_open.TryGetValue(key, out var tunnel) || tunnel.Settings != settings || !tunnel.Alive)
            {
                Close(key);
                tunnel = await OpenAsync(profile, settings, ct);
                _open[key] = tunnel;
                if (string.IsNullOrEmpty(profile.SshHostKey)) onHostKey?.Invoke(tunnel.HostKey);
            }
            return profile.Through("127.0.0.1", (int)tunnel.Port.BoundPort);
        }
        finally
        {
            gate.Release();
        }
    }

    private static async Task<Tunnel> OpenAsync(ConnectionProfile p, string settings, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(p.SshHost) || string.IsNullOrWhiteSpace(p.SshUser))
            throw new InvalidOperationException(Msg.T("SSH sunucusu ve kullanıcı adı gerekli.", "SSH server and user name are required."));

        var methods = new List<AuthenticationMethod>();
        if (!string.IsNullOrWhiteSpace(p.SshKeyPath))
        {
            PrivateKeyFile file;
            try
            {
                file = string.IsNullOrEmpty(p.SshPassword) ? new PrivateKeyFile(p.SshKeyPath) : new PrivateKeyFile(p.SshKeyPath, p.SshPassword);
            }
            catch (SshPassPhraseNullOrEmptyException)
            {
                throw new InvalidOperationException(Msg.T("SSH anahtarı parolalı; anahtar parolasını yazın.", "The SSH key has a passphrase; enter it."));
            }
            methods.Add(new PrivateKeyAuthenticationMethod(p.SshUser, file));
        }
        else
        {
            var password = p.SshPassword ?? "";
            methods.Add(new PasswordAuthenticationMethod(p.SshUser, password));
            var interactive = new KeyboardInteractiveAuthenticationMethod(p.SshUser);
            interactive.AuthenticationPrompt += (_, e) =>
            {
                foreach (var prompt in e.Prompts) prompt.Response = password;
            };
            methods.Add(interactive);
        }

        var info = new ConnectionInfo(p.SshHost.Trim(), p.SshPort > 0 ? p.SshPort : 22, p.SshUser, [.. methods])
        {
            Timeout = TimeSpan.FromSeconds(10),
        };
        var client = new SshClient(info) { KeepAliveInterval = TimeSpan.FromSeconds(30) };
        string seen = "";
        client.HostKeyReceived += (_, e) =>
        {
            seen = "SHA256:" + e.FingerPrintSHA256;
            e.CanTrust = string.IsNullOrEmpty(p.SshHostKey) || p.SshHostKey == seen;
        };

        try
        {
            await client.ConnectAsync(ct);
            var port = new ForwardedPortLocal("127.0.0.1", p.Host, (uint)p.Port);
            client.AddForwardedPort(port);
            port.Start();
            return new Tunnel(settings, client, port, seen);
        }
        catch (Exception ex)
        {
            client.Dispose();
            if (!string.IsNullOrEmpty(p.SshHostKey) && seen != "" && seen != p.SshHostKey)
                throw new InvalidOperationException(
                    Msg.T($"SSH sunucu anahtarı değişmiş! Kayıtlı: {p.SshHostKey}, gelen: {seen}. ", $"The SSH server key has changed! Saved: {p.SshHostKey}, received: {seen}. ") +
                    Msg.T("Sunucu yeniden kurulmadıysa bağlanmayın; kurulduysa bağlantı ayarında \"Kayıtlı sunucu anahtarını unut\" deyin.", "Do not connect unless the server was reinstalled; if it was, choose \"Forget the saved server key\" in the connection settings."));
            throw new InvalidOperationException("SSH: " + ex.Message, ex);
        }
    }

    public void Close(string key)
    {
        if (_open.TryRemove(key, out var tunnel)) tunnel.Dispose();
    }

    public void Dispose()
    {
        foreach (var key in _open.Keys) Close(key);
    }
}
