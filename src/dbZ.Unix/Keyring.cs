using System.Runtime.InteropServices;
using System.Text;

namespace dbZ.Services;

/// <summary>Şifreleme anahtarının sistem anahtarlığında saklanması: macOS Keychain, Linux Secret Service (libsecret).</summary>
internal static class Keyring
{
    private const string Service = "dbZ", Account = "connection-passwords";

    public static string? Read()
    {
        try { return OperatingSystem.IsMacOS() ? Mac.Read() : Linux.Read(); }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { return null; }
    }

    public static bool Write(string value)
    {
        try { return OperatingSystem.IsMacOS() ? Mac.Write(value) : Linux.Write(value); }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException) { return false; }
    }

    private static class Mac
    {
        private const string Lib = "/System/Library/Frameworks/Security.framework/Security";

        [DllImport(Lib)]
        private static extern int SecKeychainFindGenericPassword(IntPtr keychain, uint serviceLength, byte[] service, uint accountLength, byte[] account, out uint length, out IntPtr data, IntPtr item);

        [DllImport(Lib)]
        private static extern int SecKeychainAddGenericPassword(IntPtr keychain, uint serviceLength, byte[] service, uint accountLength, byte[] account, uint length, byte[] data, IntPtr item);

        [DllImport(Lib)]
        private static extern int SecKeychainItemFreeContent(IntPtr attributes, IntPtr data);

        private static readonly byte[] S = Encoding.UTF8.GetBytes(Service), A = Encoding.UTF8.GetBytes(Account);

        public static string? Read()
        {
            if (SecKeychainFindGenericPassword(0, (uint)S.Length, S, (uint)A.Length, A, out var length, out var data, 0) != 0) return null;
            var text = Marshal.PtrToStringUTF8(data, (int)length);
            _ = SecKeychainItemFreeContent(0, data);
            return text;
        }

        public static bool Write(string value)
        {
            var bytes = Encoding.UTF8.GetBytes(value);
            return SecKeychainAddGenericPassword(0, (uint)S.Length, S, (uint)A.Length, A, (uint)bytes.Length, bytes, 0) == 0;
        }
    }

    private static class Linux
    {
        private const string Secret = "libsecret-1.so.0", GLib = "libglib-2.0.so.0";

        // SecretSchema: ad, bayrak, 32 öznitelik {ad, tür}, ayrılmış alanlar; sıfırlı bellek NULL ile biter
        private static readonly IntPtr Schema = CreateSchema();

        [DllImport(Secret)]
        private static extern IntPtr secret_password_lookupv_sync(IntPtr schema, IntPtr attributes, IntPtr cancellable, out IntPtr error);

        [DllImport(Secret)]
        private static extern int secret_password_storev_sync(IntPtr schema, IntPtr attributes, IntPtr collection, [MarshalAs(UnmanagedType.LPUTF8Str)] string label, [MarshalAs(UnmanagedType.LPUTF8Str)] string password, IntPtr cancellable, out IntPtr error);

        [DllImport(Secret)]
        private static extern void secret_password_free(IntPtr password);

        [DllImport(GLib)]
        private static extern IntPtr g_hash_table_new(IntPtr hash, IntPtr equal);

        [DllImport(GLib)]
        private static extern int g_hash_table_insert(IntPtr table, IntPtr key, IntPtr value);

        [DllImport(GLib)]
        private static extern void g_hash_table_unref(IntPtr table);

        [DllImport(GLib)]
        private static extern void g_error_free(IntPtr error);

        private static IntPtr CreateSchema()
        {
            var memory = Marshal.AllocHGlobal(1024);
            Marshal.Copy(new byte[1024], 0, memory, 1024);
            Marshal.WriteIntPtr(memory, Marshal.StringToCoTaskMemUTF8("io.github.alihanyesil.dbZ"));
            Marshal.WriteIntPtr(memory, 16, Marshal.StringToCoTaskMemUTF8("account"));
            return memory;
        }

        private static T With<T>(Func<IntPtr, T> action)
        {
            var glib = NativeLibrary.Load(GLib);
            var table = g_hash_table_new(NativeLibrary.GetExport(glib, "g_str_hash"), NativeLibrary.GetExport(glib, "g_str_equal"));
            var key = Marshal.StringToCoTaskMemUTF8("account");
            var value = Marshal.StringToCoTaskMemUTF8(Account);
            try
            {
                g_hash_table_insert(table, key, value);
                return action(table);
            }
            finally
            {
                g_hash_table_unref(table);
                Marshal.FreeCoTaskMem(key);
                Marshal.FreeCoTaskMem(value);
            }
        }

        public static string? Read() => With(table =>
        {
            var found = secret_password_lookupv_sync(Schema, table, 0, out var error);
            if (error != 0) g_error_free(error);
            if (found == 0) return null;
            var text = Marshal.PtrToStringUTF8(found);
            secret_password_free(found);
            return text;
        });

        public static bool Write(string value) => With(table =>
        {
            var ok = secret_password_storev_sync(Schema, table, 0, "dbZ", value, 0, out var error);
            if (error != 0) g_error_free(error);
            return ok != 0;
        });
    }
}
