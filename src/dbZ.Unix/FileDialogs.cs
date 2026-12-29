using System.Runtime.InteropServices;

namespace dbZ;

/// <summary>
/// Sistemin kendi dosya pencereleri. Photino'nunkiler önerilen dosya adını desteklemez.
/// Pencerenin iş parçacığında çağrılmalıdır; iptalde null döner.
/// </summary>
internal static class FileDialogs
{
    public static string? Open(string title, string description, string[] extensions) =>
        OperatingSystem.IsMacOS() ? Mac.Run(null) : Gtk.Run(title, null, description, extensions);

    public static string? Save(string title, string name, string description, string[] extensions) =>
        OperatingSystem.IsMacOS() ? Mac.Run(name) : Gtk.Run(title, name, description, extensions);

    /// <summary>Linux'ta pencere açılınca klavye sayfaya ancak tıklanınca gider; odağı baştan verir.</summary>
    public static void FocusPage()
    {
        if (OperatingSystem.IsLinux()) Gtk.Focus();
    }

    private static class Gtk
    {
        [DllImport(Lib)] private static extern int gtk_widget_child_focus(IntPtr widget, int direction);

        public static void Focus() => gtk_widget_child_focus(MainWindow(), 0);

        private const string Lib = "libgtk-3.so.0", GLib = "libglib-2.0.so.0", GObject = "libgobject-2.0.so.0";
        private const int Accept = -3;

        [DllImport(Lib)] private static extern IntPtr gtk_file_chooser_native_new([MarshalAs(UnmanagedType.LPUTF8Str)] string title, IntPtr parent, int action, IntPtr accept, IntPtr cancel);
        [DllImport(Lib)] private static extern int gtk_native_dialog_run(IntPtr dialog);
        [DllImport(Lib)] private static extern void gtk_file_chooser_set_current_name(IntPtr dialog, [MarshalAs(UnmanagedType.LPUTF8Str)] string name);
        [DllImport(Lib)] private static extern int gtk_file_chooser_set_current_folder(IntPtr dialog, [MarshalAs(UnmanagedType.LPUTF8Str)] string folder);
        [DllImport(Lib)] private static extern void gtk_file_chooser_set_do_overwrite_confirmation(IntPtr dialog, int on);
        [DllImport(Lib)] private static extern IntPtr gtk_file_chooser_get_filename(IntPtr dialog);
        [DllImport(Lib)] private static extern void gtk_file_chooser_add_filter(IntPtr dialog, IntPtr filter);
        [DllImport(Lib)] private static extern IntPtr gtk_file_filter_new();
        [DllImport(Lib)] private static extern void gtk_file_filter_set_name(IntPtr filter, [MarshalAs(UnmanagedType.LPUTF8Str)] string name);
        [DllImport(Lib)] private static extern void gtk_file_filter_add_pattern(IntPtr filter, [MarshalAs(UnmanagedType.LPUTF8Str)] string pattern);
        [DllImport(Lib)] private static extern IntPtr gtk_window_list_toplevels();
        [DllImport(Lib)] private static extern IntPtr gtk_window_get_title(IntPtr window);
        [DllImport(GLib)] private static extern void g_list_free(IntPtr list);
        [DllImport(GLib)] private static extern void g_free(IntPtr memory);
        [DllImport(GObject)] private static extern void g_object_unref(IntPtr item);

        private static string _folder = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        public static string? Run(string title, string? name, string description, string[] extensions)
        {
            var save = name != null;
            var dialog = gtk_file_chooser_native_new(title, MainWindow(), save ? 1 : 0, 0, 0);
            try
            {
                gtk_file_chooser_set_current_folder(dialog, _folder);
                if (save)
                {
                    gtk_file_chooser_set_current_name(dialog, name!);
                    gtk_file_chooser_set_do_overwrite_confirmation(dialog, 1);
                }
                var filter = gtk_file_filter_new();
                gtk_file_filter_set_name(filter, description);
                foreach (var extension in extensions) gtk_file_filter_add_pattern(filter, extension == "*" ? "*" : "*." + extension);
                gtk_file_chooser_add_filter(dialog, filter);

                if (gtk_native_dialog_run(dialog) != Accept) return null;
                var chosen = gtk_file_chooser_get_filename(dialog);
                var path = Marshal.PtrToStringUTF8(chosen);
                g_free(chosen);
                _folder = Path.GetDirectoryName(path) ?? _folder;
                return path;
            }
            finally
            {
                g_object_unref(dialog);
            }
        }

        private static IntPtr MainWindow()
        {
            var list = gtk_window_list_toplevels();
            var found = IntPtr.Zero;
            for (var item = list; item != 0 && found == 0; item = Marshal.ReadIntPtr(item, IntPtr.Size))
            {
                var window = Marshal.ReadIntPtr(item);
                if (Marshal.PtrToStringUTF8(gtk_window_get_title(window)) == "dbZ") found = window;
            }
            g_list_free(list);
            return found;
        }
    }

    private static class Mac
    {
        private const string ObjC = "/usr/lib/libobjc.A.dylib";

        [DllImport(ObjC)] private static extern IntPtr objc_getClass(string name);
        [DllImport(ObjC)] private static extern IntPtr sel_registerName(string name);
        [DllImport(ObjC, EntryPoint = "objc_msgSend")] private static extern IntPtr Send(IntPtr target, IntPtr selector);
        [DllImport(ObjC, EntryPoint = "objc_msgSend")] private static extern IntPtr Send(IntPtr target, IntPtr selector, IntPtr argument);
        [DllImport(ObjC, EntryPoint = "objc_msgSend")] private static extern IntPtr SendText(IntPtr target, IntPtr selector, [MarshalAs(UnmanagedType.LPUTF8Str)] string text);

        private static IntPtr Call(IntPtr target, string selector) => Send(target, sel_registerName(selector));

        public static string? Run(string? name)
        {
            var panel = name != null
                ? Call(objc_getClass("NSSavePanel"), "savePanel")
                : Call(objc_getClass("NSOpenPanel"), "openPanel");
            if (name != null)
            {
                var text = SendText(objc_getClass("NSString"), sel_registerName("stringWithUTF8String:"), name);
                Send(panel, sel_registerName("setNameFieldStringValue:"), text);
            }
            if (Call(panel, "runModal") != 1) return null; // NSModalResponseOK
            var path = Call(Call(panel, "URL"), "path");
            return Marshal.PtrToStringUTF8(Call(path, "UTF8String"));
        }
    }
}
