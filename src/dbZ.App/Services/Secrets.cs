using System.Security.Cryptography;
using System.Text;

namespace dbZ.Services;

/// <summary>Kayıtlı parolaların şifrelenmesi. Windows'ta DPAPI; Linux ve macOS'ta anahtarı sistem anahtarlığında duran AES-GCM.</summary>
public static class Secrets
{
#if WINDOWS
    public static byte[] Protect(byte[] plain) => ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser);

    public static byte[] Unprotect(byte[] cipher) => ProtectedData.Unprotect(cipher, null, DataProtectionScope.CurrentUser);
#else
    private const int NonceSize = 12, TagSize = 16;
    private static readonly string KeyFile = Path.Combine(AppPaths.Data, "secret.key");
    // anahtar anahtarlığa yazıldıysa bu işaret durur: anahtarlık o an kapalıysa yeni anahtar üretilip eski parolalar kaybedilmesin
    private static readonly string KeyringMark = Path.Combine(AppPaths.Data, "secret.keyring");
    private static readonly Lazy<byte[]> Key = new(LoadKey, LazyThreadSafetyMode.PublicationOnly);

    public static byte[] Protect(byte[] plain)
    {
        var output = new byte[NonceSize + TagSize + plain.Length];
        var nonce = output.AsSpan(0, NonceSize);
        RandomNumberGenerator.Fill(nonce);
        using var aes = new AesGcm(Key.Value, TagSize);
        aes.Encrypt(nonce, plain, output.AsSpan(NonceSize + TagSize), output.AsSpan(NonceSize, TagSize));
        return output;
    }

    public static byte[] Unprotect(byte[] cipher)
    {
        var plain = new byte[cipher.Length - NonceSize - TagSize];
        using var aes = new AesGcm(Key.Value, TagSize);
        aes.Decrypt(cipher.AsSpan(0, NonceSize), cipher.AsSpan(NonceSize + TagSize), cipher.AsSpan(NonceSize, TagSize), plain);
        return plain;
    }

    private static byte[] LoadKey()
    {
        if (File.Exists(KeyFile)) return Convert.FromBase64String(File.ReadAllText(KeyFile));
        if (File.Exists(KeyringMark))
            return Keyring.Read() is { } stored
                ? Convert.FromBase64String(stored)
                : throw new InvalidOperationException(Msg.T("Sistem anahtarlığı açılamadı; kayıtlı parolalar okunamıyor.", "The system keyring could not be opened; saved passwords cannot be read."));

        var key = RandomNumberGenerator.GetBytes(32);
        var text = Convert.ToBase64String(key);
        if (Keyring.Write(text) && Keyring.Read() == text)
        {
            File.WriteAllText(KeyringMark, "");
            return key;
        }
        // anahtarlık yok (ör. sade pencere yöneticisi): yalnızca kullanıcının okuyabildiği dosya
        using var file = new FileStream(KeyFile, new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.Write,
            UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite,
        });
        file.Write(Encoding.ASCII.GetBytes(text));
        return key;
    }
#endif
}
