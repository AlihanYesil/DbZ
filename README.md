# dbZ

Windows, Linux ve macOS için ücretsiz, hızlı ve sade bir veritabanı yönetim uygulaması. Arayüz Türkçe ve İngilizce.

**SQL Server · PostgreSQL · MySQL / MariaDB · SQLite · Oracle · MongoDB · Redis**

> **English:** dbZ is a free desktop database client for Windows, Linux and macOS with a Turkish and English UI. Download the file for your system from [Releases](https://github.com/AlihanYesil/DbZ/releases/latest) (`.exe`, `.deb` / `.tar.gz`, or `.dmg`), install it, and switch the language with the **TR / EN** button.

## İndirme ve kurulum

### Windows

1. [Son sürüm](https://github.com/AlihanYesil/DbZ/releases/latest) sayfasından `dbZ-Setup-x.y.z.exe` dosyasını indirin.
2. Çalıştırıp sihirbazda **İleri** ile ilerleyin. Yönetici izni gerekmez.
3. Windows "bilinmeyen yayıncı" uyarısı gösterirse **Ek bilgi → Yine de çalıştır** deyin. Kurulum dosyası henüz dijital olarak imzalı değil.

**Gereksinimler:** 64 bit Windows 10 veya 11 ve [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (Windows 11'de ve güncel Windows 10'da hazır gelir). .NET kurmanız gerekmez.

### Linux

64 bit (x64) ve glibc 2.38 ya da üstü gerekir: Ubuntu 24.04, Debian 13, Linux Mint 22, Fedora 39 ve sonrası.

- **Ubuntu / Debian / Mint:** `dbZ-x.y.z-linux-x64.deb` dosyasını indirip kurun: `sudo apt install ./dbZ-x.y.z-linux-x64.deb`
- **Diğerleri:** `dbZ-x.y.z-linux-x64.tar.gz` dosyasını açıp `./dbZ` çalıştırın. WebKitGTK gerekir: Fedora'da `sudo dnf install webkit2gtk4.1 libnotify`, Arch'ta `sudo pacman -S webkit2gtk-4.1 libnotify`.

### macOS

macOS 14 ya da üstü gerekir. Apple işlemcili Mac için `macos-arm64`, Intel işlemcili Mac için `macos-x64` dosyasını indirin.

1. `.dmg` dosyasını açıp **dbZ**'yi **Applications** klasörüne sürükleyin.
2. Uygulama henüz Apple tarafından onaylı (noter tasdikli) olmadığı için ilk açılışta engellenir. **Sistem Ayarları → Gizlilik ve Güvenlik** bölümünde **Yine de Aç** deyin.

## Güncellemeler

dbZ açılışta ve açık kaldığı sürece 6 saatte bir GitHub'da yeni sürüm olup olmadığına bakar. Varsa üst çubukta **Yeni sürüm** düğmesi çıkar. Siz **Güncelle** demeden hiçbir şey indirilmez. İndirilen dosya GitHub'ın verdiği SHA-256 değeriyle doğrulanır. Linux ve macOS'ta düğme indirme sayfasını açar; yeni sürümü oradan kurarsınız.

Bu denetim için yalnızca `api.github.com` adresine istek gider; bağlantı bilgileriniz ya da verileriniz gönderilmez.

## Neler yapabilir

- Tabloları görüntüleme, düzenleme, filtreleme, toplu güncelleme ve silme
- Renklendirme ve otomatik tamamlamalı SQL editörü, sorgu planı, geçmiş ve kayıtlı sorgular
- Tablo tasarlama, indeks ve yabancı anahtar düzenleme, model diyagramı
- Excel / CSV / JSON / XML içe aktarma, Excel'e aktarma
- Veritabanları arası veri transferi, yapı ve veri eşitleme
- SQL yedeği ve SQL Server `.bak` yedeği alma / geri yükleme
- Kullanıcı ve yetki yönetimi, zamanlanmış işler, SSH tüneli

Özelliklerin kapsamı veritabanı türüne göre değişir.

## Kısayollar

| Kısayol | İşlem |
|---|---|
| `Ctrl + K` | Hızlı arama: açık veritabanlarındaki tablolar, bağlantılar, sorgular ve komutlar |
| `Ctrl + T` / `Ctrl + F` | Yeni sorgu sekmesi |
| `Ctrl + Enter` / `F5` / `Ctrl + R` | Seçili metni veya imleçteki sorguyu çalıştır |
| `Ctrl + Shift + Enter` | Tüm sorguları çalıştır |
| `Ctrl + Shift + F` | SQL'i biçimlendir |
| `Ctrl + /` | Satırı yorum yap |
| `Ctrl + S` / `Ctrl + O` | Sorguyu dosyaya kaydet / dosyadan aç |
| `Ctrl + Shift + H` | Sorgu geçmişi |
| `F2` / `Enter` | Seçili hücreyi düzenle |
| `F5` (tablo ekranında) | Açık tabloyu yenile |
| `Ctrl + W` | Sekmeyi kapat |
| `Esc` | Hücre düzenlemeyi geri al |

## Verileriniz nerede

Bağlantılar, sorgu geçmişi ve kayıtlı sorgular şu klasörde durur; uygulamayı güncellemek veya kaldırmak onu silmez:

- Windows: `%APPDATA%\dbZ`
- Linux: `~/.config/dbZ`
- macOS: `~/Library/Application Support/dbZ`

Parolalar şifreli saklanır. Şifreleme anahtarı Windows'ta DPAPI'de, macOS'ta Anahtar Zinciri'nde, Linux'ta sistem anahtarlığında durur. Linux'ta anahtarlık yoksa anahtar aynı klasörde, yalnızca sizin okuyabildiğiniz bir dosyaya yazılır.

Zamanlanmış işler Windows'ta Görev Zamanlayıcı, Linux'ta systemd, macOS'ta launchd ile çalışır.

## Sorun bildirme

[Issues](https://github.com/AlihanYesil/DbZ/issues) sayfasına yazın. Bağlantı bilgisi, parola veya gerçek veri eklemeyin.

## Kaynaktan derleme

Gerekenler: .NET 10 SDK ve Node.js 22 ya da üstü.

```powershell
cd ui; npm ci; npm run build; cd ..
dotnet publish src/dbZ.App/dbZ.csproj -c Release -o dist/dbZ
```

Linux ve macOS için ikinci komut (`linux-x64`, `osx-arm64` ya da `osx-x64`):

```bash
dotnet publish src/dbZ.Unix/dbZ.Unix.csproj -c Release -r linux-x64 --self-contained -o dist/dbZ
```

Testler `ui` klasöründe `npm test` ile çalışır.

## Yeni sürüm yayımlama

Sürüm numarasını `src/dbZ.App/dbZ.csproj` içinde güncelleyip aynı numarayla etiket gönderin:

```powershell
git tag v1.0.0.10
git push origin v1.0.0.10
```

GitHub Actions Windows ve Linux dosyalarını derleyip Release olarak yayımlar; macOS dosyaları derlenince aynı sayfaya eklenir. Mac işi GitHub'da boş bilgisayar bulamayıp düşerse **Re-run failed jobs** yeterlidir. Release notunu sonradan GitHub'da düzenleyebilirsiniz; kullanıcılar güncelleme kartında o notu görür.
