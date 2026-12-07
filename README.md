# GitHub Proje Yükleyici & Pages Otomasyonu

Windows için Electron + TypeScript + React tabanlı masaüstü uygulaması. Yerel bir proje klasörünü GitHub'a yükler, web arayüzü varsa doğru alt yol (`base path`) ve yapılandırma ile GitHub Pages'te yayınlar, yayın sonrası 404 korumasından geçirir ve doğrulanan tıklanabilir bağlantıyı hem uygulamada hem GitHub repo `homepage` alanında gösterir.

## Kurulum ve Geliştirme

### Gereksinimler
- Windows 10/11
- Node.js 20+ (v24 ile test edildi)
- İsteğe bağlı: Sistem `git` (yoksa uygulama otomatik olarak `isomorphic-git` yedek motoruna geçer)

### Adımlar
```powershell
npm install
Copy-Item .env.example .env
# .env içine GITHUB_CLIENT_ID değerinizi yazın
npm run build
npm start
```

## GitHub OAuth App Oluşturma ve Device Flow'u Etkinleştirme

Uygulama içine **client secret gömülmez**; yalnızca `GITHUB_CLIENT_ID` kullanılır.

1. GitHub'da **Settings > Developer settings > OAuth Apps > New OAuth App** yolunu izleyin.
2. **Application name** (örn. `GitHub Proje Yukleyici`), **Homepage URL** (örn. `https://github.com`) ve **Authorization callback URL** (örn. `https://github.com`) alanlarını doldurup uygulamayı oluşturun.
3. Oluşturulan OAuth App sayfasında **Enable Device Flow** kutucuğunu işaretleyin ve **Update application** butonuna tıklayın.
4. Sayfadaki **Client ID** değerini kopyalayıp proje kökündeki `.env` dosyasına yapıştırın:
   ```env
   GITHUB_CLIENT_ID=Ov23liXXXXXXXXXXXXXX
   ```
5. Client Secret oluşturmanız gerekmez ve `.env` dosyasına yazılmamalıdır.

## Personal Access Token (Yedek Yöntem)

### Classic PAT (Önerilen Yedek)
- **Public + Private + Build projeleri:** `repo` + `workflow`
- **Yalnızca Public + Build projeleri:** `public_repo` + `workflow`
- **Yalnızca saf statik (workflow gerekmeyen) Public projeler:** `public_repo`

### Fine-Grained PAT (Resmî Dokümantasyon İzinleri)
GitHub REST API dokümantasyonuna göre yeni repo oluşturma, workflow push, Pages ve Actions için:
- **Repository access:** `All repositories` (henüz var olmayan yeni repo oluşturmak için)
- **Administration:** `Read and write` (veya `Repository creation: Write`)
- **Contents:** `Read and write`
- **Workflows:** `Read and write` (`.github/workflows/pages.yml` push için)
- **Pages:** `Read and write`
- **Actions:** `Read and write`
- **Deployments:** `Read-only`
- **Metadata:** `Read-only` (otomatik)

> Not: Fine-grained PAT organizasyon kısıtları veya repo oluşturma izinlerinde sorun çıkarırsa Classic PAT (`repo` + `workflow`) kullanın.

## Testler ve Windows Paketleme

```powershell
# Tip denetimi
npm run typecheck

# Derleme (main + preload + Vite renderer)
npm run build

# Birim ve entegrasyon testleri (Vitest + MSW + yerel HTTP simülatörü)
npm test

# Electron E2E testi (Playwright)
npm run test:e2e

# Windows paketleme (unpacked klasör / NSIS + Portable)
npm run pack:win
npm run dist:win

# İsteğe bağlı: Atılabilir gerçek GitHub reposu ile uçtan uca test
# $env:GH_TEST_TOKEN="ghp_..."; npm run test:real-e2e
```

## Kısa Mimari Özet
- **Süreç Ayrımı:**
  - `src/main/`: Tüm GitHub API, git (`GIT_ASKPASS` / `isomorphic-git`), dosya sistemi, `safeStorage`, proje dedektörü, yerel `/<repo>/` simülatörü, gizli `BrowserWindow` denetleyici, yayın sonrası doğrulayıcı ve Zod doğrulamalı IPC işleyicileri.
  - `src/preload/`: `sandbox: true` uyumlu, Node bağımlılığı olmayan dar `contextBridge` API'si.
  - `src/renderer/`: Yalnızca Türkçe React kullanıcı arayüzü; token hiçbir zaman renderer'a geçmez.
- **Güvenlik:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, üretimde `connect-src 'none'` içeren katı CSP, `new URL()` tabanlı dış bağlantı izin listesi (`github.com`, `*.github.io` veya kullanıcı onaylı özel alan adı), token maskelemeli merkezi loglayıcı.
- **404 Önleme (3 Katman):**
  1. Yükleme öncesi tespit (12+ framework, `Index.html`/varlık büyük-küçük harf uyuşmazlığı, `.gitignore` çıktı denetimi, CRA `/public` koruması, SPA router `basename`, `.env` ve LFS uyarıları) + yerel `/<repo>/` simülasyonu.
  2. Doğru Pages stratejisi (branch kaynağı yalnızca `/` veya `/docs`, branch yayınında `.nojekyll`, build projelerinde CLI/env tabanlı `base` enjeksiyonu ile GitHub Actions workflow).
  3. Yayın sonrası doğrulama (`html_url`, workflow + deployments durumu, üstel geri çekilmeli `?t=` kontrolü, HTML/CSS + gizli `BrowserWindow` 404 taraması; yalnızca 3 koşul da sağlanınca "Yayında" rozeti ve repo `homepage` güncellemesi).

## Bilinen Sınırlamalar
- Ücretsiz GitHub planında özel (private) repolar için GitHub Pages desteklenmez.
- SPA history-mode (`BrowserRouter`) projelerde `404.html` kopyası sayfayı açsa da GitHub Pages yine HTTP 404 durum kodu döndürür.
- Windows Uygulama Denetimi (WDAC / Smart App Control) bulunan sistemlerde Rollup'ın imzasız `.node` eklentisi engellenebileceğinden `package.json` içinde resmî `@rollup/wasm-node` override'ı kullanılmaktadır.
- Windows kod imzalama sertifikası sağlanmadığında paketlenen `.exe` imzasız olarak üretilir.
