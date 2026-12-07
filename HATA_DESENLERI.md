# Hata Desenleri Günlüğü

Çözülen her genel hata sınıfı tek satırlık desen olarak buraya işlenir ve yeni kod yazılmadan önce taranır.

- Windows Uygulama Denetimi (WDAC) imzasız `.node` eklentisini (`rollup-win32-x64-msvc.node`) engellediğinde `package.json` `overrides` ile resmî `@rollup/wasm-node` kullanılmalıdır.
- Windows AppContainer/sandbox içinde Playwright Electron E2E çalıştırırken Chromium iç içe sandbox hatası (`0x80000003`) oluşursa yalnızca test başlatma argümanlarına `--no-sandbox --disable-gpu` eklenir; uygulama `BrowserWindow` `sandbox: true` ayarı korunur.
- Windows'ta yönetici/geliştirici modu sembolik bağ yetkisi olmadığında `electron-builder` `winCodeSign` arşivindeki macOS symlink'lerini açarken hata verir; imzasız yerel paketlemede `win.signAndEditExecutable: false` ayarlanmalıdır.
- Gizli `BrowserWindow` `webRequest` dinleyicisinde aynı-köken (`same-origin`) filtresi ve pencere kapanış (`teardown`) koruması yoksa üçüncü taraf CDN istekleri (örn. Google Fonts HTTP 0) yerel 404 / alt-yol hatası olarak yanlış sınıflandırılır.
- Windows Uygulama Denetimi (WDAC) imzasız `makensis.exe` ikilisini (`spawn UNKNOWN`) engellediğinde yerel dağıtım için bağımsız `zip`/`win-unpacked` paketi, NSIS/Portable `.exe` için GitHub Actions `windows-latest` release workflow'u kullanılmalıdır.
- Kök `.gitignore` içinde başında `/` olmadan yazılan `dist/` kuralı `tests/fixtures/**/dist/` test klasörlerini de git'ten dışlar; yalnızca kök çıktı dizini için `/dist/` kullanılmalıdır.
- GitHub Actions tag push tetiklemesinde `electron-builder` varsayılan olarak kendi yayınlamaya çalışır ve `GH_TOKEN` arar; harici release adımı (`action-gh-release`) kullanıldığında `--publish never` verilmelidir.
