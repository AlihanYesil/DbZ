using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using dbZ.Services;

namespace dbZ;

/// <summary>
/// Aynı veri klasörüyle tek pencere: iki pencere birbirinin bağlantı, sekme ve ayar değişikliğini görmez,
/// güncelleme de ikincisi açıkken kurulamaz. İkinci açılış, açık pencereyi öne getirip çıkar.
/// </summary>
internal sealed class SingleInstance : IDisposable
{
    [DllImport("user32.dll")] private static extern bool AllowSetForegroundWindow(int processId);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetLastActivePopup(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);

    private const int AnyProcess = -1;
    private const int Restore = 9;

    private readonly Mutex _owner;
    private readonly EventWaitHandle _show;
    private readonly EventWaitHandle _shown;
    private RegisteredWaitHandle? _wait;

    private SingleInstance(Mutex owner, EventWaitHandle show, EventWaitHandle shown) => (_owner, _show, _shown) = (owner, show, shown);

    /// <summary>İlk pencereyse nesneyi, zaten açık bir pencere varsa (onu öne getirip) null döndürür.</summary>
    public static SingleInstance? Claim()
    {
        try
        {
            return ClaimOrShow();
        }
        catch (UnauthorizedAccessException) // açık olan yönetici olarak çalışıyor; ona haber verilemez
        {
            MessageBox.Show(Msg.T("dbZ zaten yönetici olarak açık.", "dbZ is already open as administrator."), "dbZ", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return null;
        }
    }

    private static SingleInstance? ClaimOrShow()
    {
        var id = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(AppPaths.Data.ToUpperInvariant())))[..16];
        var show = new EventWaitHandle(false, EventResetMode.AutoReset, $"dbZ-show-{id}");
        var shown = new EventWaitHandle(false, EventResetMode.AutoReset, $"dbZ-shown-{id}");
        var owner = new Mutex(false, $"dbZ-single-{id}");
        if (Acquired(() => owner.WaitOne(0))) return new SingleInstance(owner, show, shown);

        AllowSetForegroundWindow(AnyProcess); // öne geçme hakkı şu an bu süreçte
        // Birkaç dosya birlikte açılınca süreçler aynı anda haber verir ve yanıt yalnızca birine ulaşır: yanıt gelene dek yinelenir.
        // Açık pencere o sırada kapanıyorsa sahiplik buraya geçer ve uygulama normal açılır.
        var result = WaitHandle.WaitTimeout;
        for (var i = 0; i < 20 && result == WaitHandle.WaitTimeout; i++)
        {
            show.Set();
            if (Acquired(() => (result = WaitHandle.WaitAny([owner, shown], 500)) == 0)) return new SingleInstance(owner, show, shown);
        }
        if (result == WaitHandle.WaitTimeout)
            MessageBox.Show(Msg.T("dbZ zaten açık ama yanıt vermiyor.", "dbZ is already open but not responding."), "dbZ", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        return null;
    }

    // Çöken pencerenin bıraktığı sahiplik de alınmış sayılır
    private static bool Acquired(Func<bool> wait)
    {
        try { return wait(); }
        catch (AbandonedMutexException) { return true; }
    }

    /// <summary>Sonraki açılışlarda bu pencere öne getirilir.</summary>
    public void Attach(Form form, Action opened) => form.Shown += (_, _) =>
        _wait = ThreadPool.RegisterWaitForSingleObject(_show, (_, _) =>
        {
            try { form.BeginInvoke(() =>
            {
                BringToFront(form);
                opened();
            }); }
            catch (InvalidOperationException) { } // pencere kapandı
        }, null, Timeout.Infinite, false);

    private void BringToFront(Form form)
    {
        if (IsIconic(form.Handle)) ShowWindow(form.Handle, Restore);
        SetForegroundWindow(GetLastActivePopup(form.Handle)); // açık bir soru penceresi varsa o
        _shown.Set();
    }

    public void Dispose()
    {
        _wait?.Unregister(null);
        _owner.ReleaseMutex();
        _owner.Dispose();
        _show.Dispose();
        _shown.Dispose();
    }
}
