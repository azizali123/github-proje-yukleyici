# GitHub Proje Yükleyici & Pages Otomasyonu

Windows için Electron + TypeScript + React tabanlı **tam bağımsız** masaüstü uygulaması. Yerel bir proje klasörünü GitHub'a yükler, web arayüzü varsa doğru alt yol (`base path`) ve yapılandırma ile GitHub Pages'te yayınlar, yayın sonrası 404 korumasından geçirir, doğrulanmış tıklanabilir bağlantıyı hem GitHub repo `homepage` alanına hem (isteğinizle **"Doğrula ve README'ye Ekle"** butonuyla) `README.md` dosyasına commit eder.

---

## 1. Son Kullanıcı Kurulumu (Hiçbir Ek Program Gerekmez)

Son kullanıcı bilgisayarında **Node.js, Electron, Git veya Python kurulu olması gerekmez**:
- **Electron, Chromium ve Node.js çalışma zamanı** `.exe` paketinin içine gömülüdür.
- **Git** kurulu değilse uygulama otomatik olarak gömülü saf JavaScript **`isomorphic-git`** motorunu kullanır (mevcut `.git` incelemesi, git geçmişi gizli bilgi taraması, `init`, dal çevirme, commit ve HTTPS push dahil).
- **Python** hiçbir aşamada gerekmez.

### Kurulum Seçenekleri
1. **Türkçe Inno Setup 6 Kurulum Sihirbazı (Önerilen):** GitHub Releases sayfasından `GitHub-Proje-Yukleyici-InnoSetup-1.0.0.exe` dosyasını indirip çalıştırın. Yönetici izni gerektirmeden kurulur; Masaüstü ve Başlat Menüsü kısayollarını otomatik oluşturur.
2. **NSIS Kurulum Sihirbazı / Taşınabilir Sürüm (Portable):** Alternatif olarak `GitHub-Proje-Yukleyici-Setup-1.0.0.exe`, `GitHub-Proje-Yukleyici-Portable-1.0.0.exe` veya `.zip` paketini kullanabilirsiniz.
3. https://github.com/azizali123/github-proje-yukleyici/releases/tag/v1.0.3

---

## 2. Kaynak Koddan Tek Tıkla Kurulum (`Kurulum-Baslat.bat`)

Bu repoyu kaynak kod olarak temiz bir Windows bilgisayara indirdiyseniz, proje kökündeki **`Kurulum-Baslat.bat`** dosyasına çift tıklayın:
- Bilgisayarda Node.js yoksa Windows `winget` ile kurulum seçeneği sunar.
- Git yoksa gömülü `isomorphic-git` hakkında bilgi verir ve isteğe bağlı Git kurulumu sunar.
- Bağımlılıkları (Electron dahil) kurar, uygulamayı derler ve isteğinize göre doğrudan başlatır veya bağımsız `.exe` kurulum dosyalarını üretir.

Manuel geliştirici komutları:
```powershell
npm install
Copy-Item .env.example .env
npm run build
npm start
```

---

## 3. Bu Projeyi GitHub'a Yükleme ve Otomatik Release Alma

Projede hazır GitHub Actions iş akışları bulunur:
- `.github/workflows/ci.yml`: Her `main` push / PR'da tip denetimi, derleme, 65+ Vitest testi ve Playwright Electron E2E testini çalıştırır.
- `.github/workflows/release.yml`: `v*` etiketi push edildiğinde Windows Setup + Portable `.exe` dosyalarını otomatik derleyip **GitHub Releases**'a yükler.

```powershell
git remote add origin https://github.com/<KULLANICI_ADINIZ>/<REPO_ADINIZ>.git
git push -u origin main
git tag v1.0.0
git push origin v1.0.0
```

---

## 4. GitHub OAuth App Oluşturma ve Device Flow'u Etkinleştirme

Uygulama içine **client secret gömülmez**; yalnızca `GITHUB_CLIENT_ID` kullanılır.

1. GitHub'da **Settings > Developer settings > OAuth Apps > New OAuth App** yolunu izleyin.
2. **Application name**, **Homepage URL** (`https://github.com`) ve **Authorization callback URL** (`https://github.com`) alanlarını doldurup uygulamayı oluşturun.
3. Uygulama sayfasında **Enable Device Flow** kutucuğunu işaretleyip **Update application** butonuna tıklayın.
4. **Client ID** değerini `.env` dosyasına yazın (paketli `.exe` kullanırken `.env` dosyasını `.exe` yanına veya `%APPDATA%\github-proje-yukleyici\.env` konumuna koyabilirsiniz):
   ```env
   GITHUB_CLIENT_ID=Ov23liXXXXXXXXXXXXXX
   ```
5. OAuth App kurmak istemiyorsanız **Personal Access Token (PAT)** sekmesi ek yapılandırma olmadan doğrudan çalışır.

## Personal Access Token (Yedek Yöntem)

### Classic PAT (Önerilen Yedek) BUNU ÖRERİYORUM DAHA KOLAY
- **Public + Private + Build projeleri:** `repo` + `workflow`
- **Yalnızca Public + Build projeleri:** `public_repo` + `workflow`
- **Yalnızca saf statik Public projeler:** `public_repo`

### Fine-Grained PAT (Resmî Dokümantasyon İzinleri)
- **Repository access:** `All repositories` (yeni repo oluşturabilmek için)
- **Administration:** `Read and write` (veya `Repository creation: Write`)
- **Contents:** `Read and write`
- **Workflows:** `Read and write`
- **Pages:** `Read and write`
- **Actions:** `Read and write`
- **Deployments:** `Read-only`
- **Metadata:** `Read-only` (otomatik)

---

## Testler ve Windows Paketleme

```powershell
npm run typecheck    # TypeScript strict (main + renderer)
npm run build        # main + preload + Vite renderer
npm test             # Birim ve entegrasyon testleri (Vitest)
npm run test:e2e     # Gerçek Electron E2E testi (Playwright)
npm run pack:win     # Unpacked Windows klasörü (release/win-unpacked/)
npm run pack:inno    # Türkçe Inno Setup 6 kurulum dosyası (Inno Setup 6 gerektirir)
npm run dist:win     # Bağımsız Windows Setup + Portable .exe (release/)
```

## Kısa Mimari Özet
- **Süreç Ayrımı:** `src/main/` (GitHub API, git/`isomorphic-git`, `safeStorage`, dedektör, simülatör, doğrulayıcı, Zod IPC), `src/preload/` (`sandbox: true` uyumlu dar `contextBridge`), `src/renderer/` (Türkçe React UI — token asla renderer'a geçmez).
- **Güvenlik:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, üretimde `connect-src 'none'` katı CSP, `new URL()` dış bağlantı izin listesi (`github.com`, `*.github.io` veya kullanıcı onaylı özel alan adı), merkezi token maskeleme.
- **404 Önleme (3 Katman):** Yükleme öncesi 12+ framework tespiti + `/<repo>/` yerel simülasyon; doğru Pages stratejisi (branch kaynağı yalnızca `/` veya `/docs`, `.nojekyll`, CLI `base` enjeksiyonu); yayın sonrası 3 koşullu doğrulama + aynı-kökenli varlık denetimi + **"Doğrula ve README'ye Ekle"** akışı.

## Bilinen Sınırlamalar
- Ücretsiz GitHub planında özel (private) repolar için GitHub Pages desteklenmez.
- SPA history-mode (`BrowserRouter`) projelerde `404.html` kopyası sayfayı açsa da HTTP durum kodu yine 404 döner.
- Windows Uygulama Denetimi (WDAC) altında Rollup'ın imzasız `.node` eklentisi engellenebildiğinden `package.json` içinde resmî `@rollup/wasm-node` override'ı kullanılır.
---

## Windows 11 Akıllı Uygulama Denetimi ve Kod İmzalama (Code Signing)

Windows 11 **Akıllı Uygulama Denetimi (Smart App Control)** açık olan bilgisayarlarda, dijital kod imzalama sertifikası (Authenticode) taşımayan yeni `.exe` kurulum dosyaları *"Akıllı Uygulama Denetimi, güvenli olmayabilecek bir uygulamayı engelledi"* uyarısıyla engellenir.

### 1. Geliştirici / Yerel Kullanım (İmzasız)
Resmî `electron.exe` ikilisi Microsoft bulut itibar sisteminde tanındığı için proje klasöründe `npm start` veya `Kurulum-Baslat.bat` ile doğrudan çalıştırabilirsiniz.

### 2. Başka Bilgisayarlarda Engellenmeden Dağıtım (Resmî Kod İmzalama)
[`.github/workflows/release.yml`](.github/workflows/release.yml) iki resmî otomatik imzalama yöntemini hazır olarak destekler (secret/variable tanımlı değilse imzasız derleme akışı bozulmadan çalışmaya devam eder):

#### Seçenek A — Standart Kod İmzalama Sertifikası (`.pfx` / DigiCert, Sectigo, SSL.com)
Repo **Settings > Secrets and variables > Actions > Secrets** altına şu iki değeri ekleyin:
- `CSC_LINK`: `.pfx` sertifikanızın base64 metni
- `CSC_KEY_PASSWORD`: `.pfx` sertifika parolası

`CSC_LINK` tanımlı olduğunda `release.yml` otomatik olarak `-c.win.signAndEditExecutable=true` ile imzalı `Setup .exe` ve `Portable .exe` üretir.

#### Seçenek B — Microsoft Azure Artifact Signing (Trusted Signing)
Repo **Secrets** altına:
- `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`

Repo **Variables** altına:
- `AZURE_TRUSTED_SIGNING_ENDPOINT` (örn. `https://eus.codesigning.azure.net/`)
- `AZURE_TRUSTED_SIGNING_ACCOUNT`
- `AZURE_TRUSTED_SIGNING_PROFILE`

Bu değişkenler tanımlandığında `release.yml`, `azure/trusted-signing-action@v0.5.0` adımıyla `release/` altındaki tüm `.exe` dosyalarını SHA-256 + RFC3161 zaman damgasıyla otomatik imzalar.

#### Seçenek C — Açık Kaynak Projeler İçin Ücretsiz İmzalama (SignPath Foundation)
Herkese açık (open-source) GitHub repoları için [SignPath Foundation](https://signpath.org/) ücretsiz Authenticode kod imzalama programı sunar.
