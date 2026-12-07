# GitHub Proje Yükleyici & Pages Otomasyonu

Yerel bir proje klasörünü tek uygulamadan GitHub'a yükleyen, web arayüzü varsa **GitHub Pages** üzerinde 404 hatası olmadan yayınlayan ve doğrulanan tıklanabilir web adresini hem repo ana sayfasına hem `README.md` dosyasına ekleyen Windows masaüstü uygulaması.

- **Hiçbir ek kurulum gerekmez:** Bilgisayarda **Node.js, Electron, Git veya Python** kurulu olması şart değildir (çalışma zamanı ve saf JS `isomorphic-git` paketin içine gömülüdür).

---

## 1. İndir ve Kur

En güncel sürümü GitHub Releases sayfasından indirin:

👉 **[En Güncel Sürümü İndir (Releases)](https://github.com/azizali123/github-proje-yukleyici/releases/latest)**

- **Kurulum Sihirbazı (Önerilen):** `GitHub-Proje-Yukleyici-Kurulum-1.0.0.exe` (Türkçe kurulum, yönetici izni gerektirmez, masaüstü kısayolu oluşturur)
- **Kurulumsuz / Taşınabilir:** `GitHub-Proje-Yukleyici-Portable-1.0.0.exe` veya `GitHub.Proje.Yukleyici-1.0.0-win.zip`
- **Kaynak Koddan Tek Tıkla:** Repoyu indirip **`Kurulum-Baslat.bat`** dosyasına çift tıklayın (Node.js yoksa kurulum seçeneği sunar).

> **Windows 11 Notu:** Bilgisayarınızda *Akıllı Uygulama Denetimi* açıksa imzasız `.exe` dosyası engellenebilir; bu durumda proje klasöründen `Kurulum-Baslat.bat` (veya `npm start`) ile doğrudan çalıştırabilirsiniz.

---

## 2. GitHub Girişi (En Kolay Yöntem: Classic Token)

Uygulamayı ek ayar yapmadan en hızlı şekilde **Personal Access Token (Classic)** ile kullanabilirsiniz:

1. GitHub hesabınıza girin ve sağ üstteki profil fotoğrafınıza tıklayın → **Settings**
2. Sol menünün en altından **Developer settings** → **Personal access tokens** → **Tokens (classic)** yolunu açın.
3. **Generate new token** → **Generate new token (classic)** seçeneğine tıklayın.
4. **Note** alanına bir isim yazın (örn. `Proje Yukleyici`) ve **Expiration** süresini seçin.
5. **Select scopes** bölümünde yetki kutucuklarını işaretleyin:
   - Tüm özelliklerin eksiksiz çalışması için **Select scopes** alanındaki tüm kutucukları işaretleyebilirsiniz.
   - *(Daha kısıtlı/en az yetki tercih ederseniz yalnızca **`repo`** + **`workflow`** kutucuklarını işaretlemeniz de yeterlidir.)*

> [!WARNING]
> **Önemli Güvenlik Uyarısı:** **Select scopes** alanındaki tüm kutucukları işaretlemek, GitHub hesabınız üzerinde **tam yetkiye sahip** bir Access Token oluşturur. Bu token'ı kimseyle paylaşmamanız, projelere/dosyalara yapıştırmamanız ve dikkatli kullanmanız önerilir. Token yalnızca cihazınızda Electron `safeStorage` ile şifrelenerek saklanır; loglara ve dosyalara düz metin olarak yazılmaz.

6. Sayfanın en altındaki **Generate token** butonuna tıklayın ve üretilen `ghp_...` kodunu kopyalayın.
7. Uygulamada **Personal Access Token** sekmesine yapıştırıp **Token ile Giriş Yap** butonuna basın.

---

## 3. Kullanım (3 Adım)

1. **Klasör Seç:** Bilgisayarınızdaki proje klasörünü seçin (proje türü, paket yöneticisi, büyük dosya ve gizli bilgi taraması otomatik yapılır).
2. **Repo Ayarla & Yükle:** Repo adı ve görünürlüğü (`Public` / `Private`) seçip **GitHub'a Yükle ve Yayınla** butonuna basın.
3. **Doğrula & Aç:** Yayın tamamlandığında **"Doğrula ve README'ye Ekle"** butonuna basarak sitenin 404 vermediğini doğrulayın, tıklanabilir web bağlantısını `README.md` dosyasına commit edin ve **"Web Arayüzünü Aç"** ile açın.

---

<details>
<summary><strong>Alternatif Giriş Yöntemleri (OAuth Device Flow &amp; Fine-Grained PAT)</strong></summary>

### OAuth Device Flow
1. GitHub'da **Settings > Developer settings > OAuth Apps > New OAuth App** ile uygulama oluşturun (`Homepage URL` ve `Callback URL`: `https://github.com`).
2. Oluşturduğunuz uygulamada **Enable Device Flow** kutusunu işaretleyip kaydedin (client secret gerekmez).
3. **Client ID** değerini `.env` dosyasına yazın (paketli `.exe` için `.exe` yanına veya `%APPDATA%\github-proje-yukleyici\.env` içine koyabilirsiniz):
   ```env
   GITHUB_CLIENT_ID=Ov23liXXXXXXXXXXXXXX
   ```

### Fine-Grained PAT İzinleri
Yeni repo oluşturma ve Pages/Actions otomasyonu için:
- **Repository access:** `All repositories`
- **Repository permissions:** `Administration (Read and write)`, `Contents (Read and write)`, `Workflows (Read and write)`, `Pages (Read and write)`, `Actions (Read and write)`, `Deployments (Read-only)`, `Metadata (Read-only)`

*(Yetki hatası yaşarsanız yukarıdaki **Tokens (classic)** yöntemini kullanmanız önerilir.)*

</details>

<details>
<summary><strong>Geliştirici Komutları, Mimari ve Kod İmzalama</strong></summary>

### Geliştirme ve Test Komutları
```powershell
npm install          # Bağımlılıkları kur
npm run typecheck    # TypeScript strict denetimi (main + renderer)
npm run build        # Ana süreç + preload + Vite arayüz derlemesi
npm start            # Uygulamayı başlat
npm test             # 63 Vitest birim & entegrasyon testi
npm run test:e2e     # Playwright Electron E2E testi
npm run pack:win     # Unpacked Windows klasörü (release/win-unpacked/)
npm run pack:inno    # Türkçe Windows Kurulum dosyası (GitHub-Proje-Yukleyici-Kurulum-*.exe)
npm run dist:win     # NSIS Setup + Portable + ZIP (release/)
```

### Mimari ve Güvenlik Özeti
- **Süreç Ayrımı:** `src/main/` (GitHub API, git/`isomorphic-git`, `safeStorage`, 12+ framework dedektörü, yerel `/<repo>/` simülatörü, yayın sonrası doğrulayıcı, Zod IPC), `src/preload/` (`sandbox: true` dar `contextBridge`), `src/renderer/` (Türkçe React arayüzü — token asla renderer'a geçmez).
- **Güvenlik:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, üretimde `connect-src 'none'` katı CSP, `new URL()` dış bağlantı izin listesi (`github.com`, `*.github.io` veya onaylı özel alan adı), maskelemeli loglama.
- **Bilinen Sınırlamalar:** Ücretsiz GitHub planında özel (private) repolar için GitHub Pages desteklenmez; SPA history-mode (`BrowserRouter`) projelerde `404.html` kopyası sayfayı açsa da HTTP durum kodu 404 döner.

### Windows 11 Akıllı Uygulama Denetimi için Otomatik Kod İmzalama
[`.github/workflows/release.yml`](.github/workflows/release.yml) iki imzalama yöntemini hazır destekler (tanımlı değilse imzasız derleme çalışır):
- **`.pfx` Sertifika:** Repo Secrets altına `CSC_LINK` (base64 `.pfx`) ve `CSC_KEY_PASSWORD` ekleyin.
- **Microsoft Azure Artifact Signing:** Repo Secrets altına `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`; Repo Variables altına `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT`, `AZURE_TRUSTED_SIGNING_PROFILE` ekleyin.
- **Açık Kaynak (Ücretsiz):** [SignPath Foundation](https://signpath.org/) ile ücretsiz Authenticode imzalama başvurusu yapılabilir.

</details>
