# dbZ

Windows için ücretsiz, hızlı ve sade bir veritabanı yönetim uygulaması. Arayüz Türkçe ve İngilizce.

**SQL Server · PostgreSQL · MySQL / MariaDB · SQLite · Oracle · MongoDB · Redis**

> **English:** dbZ is a free desktop database client for Windows with a Turkish and English UI. Download `dbZ-Setup-x.y.z.exe` from [Releases](https://github.com/AlihanYesil/DbZ/releases/latest), run it, and switch the language with the **TR / EN** button.

## İndirme ve kurulum

1. [Son sürüm](https://github.com/AlihanYesil/DbZ/releases/latest) sayfasından `dbZ-Setup-x.y.z.exe` dosyasını indirin.
2. Çalıştırıp sihirbazda **İleri** ile ilerleyin. Yönetici izni gerekmez.
3. Windows "bilinmeyen yayıncı" uyarısı gösterirse **Ek bilgi → Yine de çalıştır** deyin. Kurulum dosyası henüz dijital olarak imzalı değil.

**Gereksinimler:** 64 bit Windows 10 veya 11 ve [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (Windows 11'de ve güncel Windows 10'da hazır gelir). .NET kurmanız gerekmez.

**Linux ve macOS desteklenmiyor.**

## Güncellemeler

dbZ açılışta ve açık kaldığı sürece 6 saatte bir GitHub'da yeni sürüm olup olmadığına bakar. Varsa üst çubukta **Yeni sürüm** düğmesi çıkar. Siz **Güncelle** demeden hiçbir şey indirilmez. İndirilen dosya GitHub'ın verdiği SHA-256 değeriyle doğrulanır.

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
| `Ctrl + K` | Komut paleti |
| `Ctrl + T` / `Ctrl + F` | Yeni sorgu sekmesi |
| `Ctrl + Enter` / `F5` / `Ctrl + R` | Seçili metni veya imleçteki sorguyu çalıştır |
| `Ctrl + Shift + Enter` | Tüm sorguları çalıştır |
| `Ctrl + Shift + F` | SQL'i biçimlendir |
| `Ctrl + /` | Satırı yorum yap |
| `Ctrl + S` / `Ctrl + O` | Sorguyu dosyaya kaydet / dosyadan aç |
| `Ctrl + Shift + H` | Sorgu geçmişi |
| `Ctrl + W` | Sekmeyi kapat |
| `Esc` | Hücre düzenlemeyi geri al |

## Verileriniz nerede

Bağlantılar, sorgu geçmişi ve kayıtlı sorgular `%APPDATA%\dbZ` klasöründe durur. Uygulamayı güncellemek veya kaldırmak bu klasörü silmez.

## Sorun bildirme

[Issues](https://github.com/AlihanYesil/DbZ/issues) sayfasına yazın. Bağlantı bilgisi, parola veya gerçek veri eklemeyin.

## Kaynaktan derleme

Gerekenler: .NET 10 SDK ve Node.js 22.

```powershell
cd ui; npm ci; npm run build; cd ..
dotnet publish src/dbZ.App/dbZ.csproj -c Release -o dist/dbZ
```

Testler `ui` klasöründe `npm test` ile çalışır.

## Yeni sürüm yayımlama

Sürüm numarasını `src/dbZ.App/dbZ.csproj` içinde güncelleyip aynı numarayla etiket gönderin:

```powershell
git tag v1.0.0.1
git push origin v1.0.0.1
```

GitHub Actions kurulum dosyasını derleyip Release olarak yayımlar. Release notunu sonradan GitHub'da düzenleyebilirsiniz; kullanıcılar güncelleme kartında o notu görür.
