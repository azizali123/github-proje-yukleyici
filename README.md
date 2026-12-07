# GitHub Proje Yükleyici & Pages Otomasyonu

Yerel bir proje klasörünü tek uygulamadan GitHub'a yükleyen, web arayüzü varsa **GitHub Pages** üzerinde 404 hatası olmadan yayınlayan ve doğrulanan tıklanabilir web adresini hem repo ana sayfasına hem `README.md` dosyasına ekleyen Windows masaüstü uygulaması.

- **Hiçbir ek kurulum gerekmez:** Bilgisayarda **Node.js, Electron, Git veya Python** kurulu olması şart değildir (çalışma zamanı ve saf JS `isomorphic-git` paketin içine gömülüdür).

---

## 1. GitHub Personal Access Token (Classic) Oluşturma

Uygulamanın GitHub hesabınıza erişebilmesi için bir erişim anahtarı (token) oluşturun:

1. GitHub hesabınızda **Settings** (Ayarlar) menüsüne girin ve sol alt kısımdan **Developer settings** seçeneğine tıklayın.
2. **Personal access tokens > Tokens (classic)** yolunu izleyin.
3. Sağ üstten **Generate new token > Generate new token (classic)** seçeneğine tıklayın.
4. **Note** kısmına token için açıklayıcı bir isim yazın (örn. `Proje Yukleyici`).
5. **Expiration** bölümünden geçerlilik süresini seçin (örn. `90 days`).
6. **Select scopes** (İzinler) kısmından yetki kutucuklarını işaretleyin:
   - **Önerilen (en az yetki):** Yalnızca **`repo`** ve **`workflow`** kutucuklarını işaretlemek uygulamanın tüm repo, commit, GitHub Actions ve GitHub Pages işlemleri için yeterlidir.
   - Tüm kutucukları işaretlerseniz de çalışır; ancak aşağıda belirtilen güvenlik uyarısını dikkate alın.
7. En alttaki **Generate token** butonuna basın.
8. Oluşturulan `ghp_...` ile başlayan anahtarı **hemen kopyalayın** (sayfadan ayrıldıktan sonra bir daha görüntülenemez).

---

## 2. Uygulama Kurulumu ve Giriş

En güncel sürümü GitHub Releases sayfasından indirin:

👉 **[En Güncel Sürümü İndir (Releases)](https://github.com/azizali123/github-proje-yukleyici/releases/latest)**

1. İndirdiğiniz **`GitHub-Proje-Yukleyici-Kurulum-1.0.0.exe`** (veya `GitHub-Proje-Yukleyici-Setup-1.0.0.exe`) dosyasını çalıştırın.
   - *Alternatifler:* Kurulumsuz **`GitHub-Proje-Yukleyici-Portable-1.0.0.exe`**, `.zip` arşivi veya kaynak koddan tek tıkla **`Kurulum-Baslat.bat`**.
2. Kurulum sihirbazında **"Yalnızca benim için"** seçeneğini işaretleyip kurulumu tamamlayın ve uygulamayı başlatın.
3. Giriş ekranında **"Personal Access Token (Yedek)"** sekmesine geçin.
4. Kopyaladığınız `ghp_...` token'ını ilgili alana yapıştırıp **"Token ile Giriş Yap"** butonuna tıklayın.

> **Windows 11 Notu:** Bilgisayarınızda *Akıllı Uygulama Denetimi* açıksa imzasız `.exe` dosyası engellenebilir; bu durumda proje klasöründen `Kurulum-Baslat.bat` (veya `npm start`) ile doğrudan çalıştırabilirsiniz.

---

## 3. Proje Yükleme ve Yayınlama

1. **Klasör Seç:** Bilgisayarınızdaki proje klasörünü seçin (proje türü, paket yöneticisi, büyük dosya ve gizli bilgi taraması otomatik yapılır).
2. **Repo Ayarla & Yükle:** Repo adı ve görünürlüğü (`Public` / `Private`) seçip **GitHub'a Yükle ve Yayınla** butonuna basın.
3. **Doğrula & Aç:** Yayın tamamlandığında **"Doğrula ve README'ye Ekle"** butonuna basarak sitenin 404 vermediğini doğrulayın, tıklanabilir web bağlantısını `README.md` dosyasına commit edin ve **"Web Arayüzünü Aç"** ile açın.

---

## Güvenlik Notları

> [!WARNING]
> - **Token Görünürlüğü:** `ghp_...` erişim anahtarınızı kimseyle paylaşmayın ve ekran görüntülerinde/videolarda görünmemesine dikkat edin. Bir anahtar yanlışlıkla görünür hale geldiyse hesap güvenliği için **GitHub > Settings > Developer settings > Personal access tokens > Tokens (classic)** bölümünden ilgili anahtarı hemen **Delete (Sil)** butonuyla iptal edin.
> - **Gereksiz İzinler:** **Select scopes** alanındaki tüm kutucukları işaretlemek, GitHub hesabınız üzerinde **tam yetkiye sahip** bir Access Token oluşturur. Güvenlik prensibi gereği yalnızca uygulamanın ihtiyaç duyduğu **`repo`** ve **`workflow`** izinlerini vermeniz önerilir.
> - **Yerel Saklama:** Uygulama, token'ı cihazınızda Electron `safeStorage` ile şifreleyerek saklar; loglara veya düz metin dosyalara yazmaz.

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
