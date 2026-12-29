using System.Collections.Concurrent;
using System.Runtime.InteropServices;

namespace dbZ;

/// <summary>Photino'nun macOS'ta eksik bıraktıkları: Cmd+Q'da kapanış sorusu ve iç içe pencere açabilen ana iş parçacığı çağrısı.</summary>
internal static class MacApp
{
    private const string ObjC = "/usr/lib/libobjc.A.dylib";
    private const string CoreFoundation = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";

    [DllImport(ObjC)] private static extern IntPtr objc_getClass(string name);
    [DllImport(ObjC)] private static extern IntPtr sel_registerName(string name);
    [DllImport(ObjC)] private static extern IntPtr object_getClass(IntPtr item);
    [DllImport(ObjC)] private static extern IntPtr class_replaceMethod(IntPtr type, IntPtr selector, IntPtr implementation, string signature);
    [DllImport(ObjC)] private static extern IntPtr objc_msgSend(IntPtr target, IntPtr selector);
    [DllImport(ObjC, EntryPoint = "objc_msgSend")] private static extern IntPtr Send(IntPtr target, IntPtr selector, IntPtr argument);
    [DllImport(CoreFoundation)] private static extern IntPtr CFRunLoopGetMain();
    [DllImport(CoreFoundation)] private static extern IntPtr CFRunLoopTimerCreate(IntPtr allocator, double fireDate, double interval, nuint flags, nint order, IntPtr callback, IntPtr context);
    [DllImport(CoreFoundation)] private static extern void CFRunLoopAddTimer(IntPtr loop, IntPtr timer, IntPtr mode);
    [DllImport(CoreFoundation)] private static extern void CFRelease(IntPtr item);

    private delegate nuint ShouldTerminate(IntPtr self, IntPtr selector, IntPtr sender);
    private delegate void TimerFired(IntPtr timer, IntPtr info);

    // yerel kod bunları çağırdığı sürece bellekten atılmamalılar
    private static ShouldTerminate? _shouldTerminate;
    private static readonly TimerFired Fired = (_, _) => { if (Pending.TryDequeue(out var action)) action!(); };
    private static readonly ConcurrentQueue<Action> Pending = new();

    /// <summary>Cmd+Q, Dock'tan çıkış ve oturum kapatma, pencerenin kapatma düğmesiyle aynı soruyu sorar.</summary>
    public static void OnQuit(Func<bool> cancel)
    {
        _shouldTerminate = (_, _, _) => cancel() ? 0u : 1u;
        var app = objc_msgSend(objc_getClass("NSApplication"), sel_registerName("sharedApplication"));
        var handler = objc_msgSend(app, sel_registerName("delegate"));
        if (handler == 0)
        {
            handler = objc_msgSend(objc_getClass("NSObject"), sel_registerName("new"));
            Send(app, sel_registerName("setDelegate:"), handler);
        }
        class_replaceMethod(object_getClass(handler), sel_registerName("applicationShouldTerminate:"),
            Marshal.GetFunctionPointerForDelegate(_shouldTerminate), "Q@:@");
    }

    /// <summary>
    /// Photino'nun Invoke'u ana kuyruğun içinde çalışır; orada açılan pencere kuyruğu beklediği için hiç görünmez.
    /// Zamanlayıcı kuyruğun dışında çalışır.
    /// </summary>
    public static void Run(Action action)
    {
        Pending.Enqueue(action);
        var timer = CFRunLoopTimerCreate(0, 0, 0, 0, 0, Marshal.GetFunctionPointerForDelegate(Fired), 0);
        var modes = Marshal.ReadIntPtr(NativeLibrary.GetExport(NativeLibrary.Load(CoreFoundation), "kCFRunLoopCommonModes"));
        CFRunLoopAddTimer(CFRunLoopGetMain(), timer, modes);
        CFRelease(timer);
    }
}
