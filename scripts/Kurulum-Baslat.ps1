$ErrorActionPreference = "Stop"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  GitHub Proje Yukleyici - Bagimsiz Kurulum ve Baslatici" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Bilgi: Bu uygulama Python gerektirmez." -ForegroundColor Gray
Write-Host "Bilgi: Electron, npm install ile otomatik indirilir; Git yoksa gomulu isomorphic-git kullanilir." -ForegroundColor Gray
Write-Host ""

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

function Refresh-Path {
  $machine = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [System.Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = "$machine;$user"
}

function Has-Command([string]$name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

# 1. Node.js kontrolu (kaynak koddan derlemek icin)
if (-not (Has-Command "node")) {
  Write-Host "[UYARI] Bilgisayarda Node.js bulunamadi." -ForegroundColor Yellow
  if (Has-Command "winget") {
    $ans = Read-Host "Node.js LTS (OpenJS.NodeJS.LTS) winget ile otomatik kurulsun mu? (E/H)"
    if ($ans -match "^[EeYy]") {
      winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
      Refresh-Path
    } else {
      Write-Host "Kurulum iptal edildi. https://nodejs.org adresinden Node.js LTS kurabilir veya GitHub Releases'tan hazir Setup .exe indirebilirsiniz." -ForegroundColor Red
      exit 1
    }
  } else {
    Write-Host "winget bulunamadi. Lutfen https://nodejs.org adresinden Node.js LTS kurun veya hazir Setup .exe kullanin." -ForegroundColor Red
    exit 1
  }
}

if (-not (Has-Command "node")) {
  Write-Host "Node.js kuruldu ancak PATH guncellenmedi. Pencereyi kapatip Kurulum-Baslat.bat dosyasini yeniden calistirin." -ForegroundColor Yellow
  exit 0
}

Write-Host "[OK] Node.js: $(node -v)" -ForegroundColor Green

# 2. Git kontrolu (istege bagli — gomulu isomorphic-git yedek motoru mevcut)
if (-not (Has-Command "git")) {
  Write-Host "[BILGI] Sistem Git kurulu degil. Uygulama gomulu isomorphic-git ile Git olmadan da calisir." -ForegroundColor Yellow
  if (Has-Command "winget") {
    $ansGit = Read-Host "Istege bagli olarak Git for Windows da kurulsun mu? (E/H)"
    if ($ansGit -match "^[EeYy]") {
      winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
      Refresh-Path
    }
  }
} else {
  Write-Host "[OK] Git: $(git --version)" -ForegroundColor Green
}

# 3. .env kontrolu
if (-not (Test-Path ".env") -and (Test-Path ".env.example")) {
  Copy-Item ".env.example" ".env"
  Write-Host "[BILGI] .env.example kopyalanarak .env olusturuldu (Device Flow icin GITHUB_CLIENT_ID ekleyebilirsiniz; PAT icin gerekmez)." -ForegroundColor Cyan
}

# 4. Bagimliliklari kur ve derle
Write-Host ""
Write-Host "Bagimliliklar (Electron dahil) kuruluyor..." -ForegroundColor Cyan
npm install
if ($LASTEXITCODE -ne 0) {
  Write-Host "[HATA] npm install basarisiz oldu." -ForegroundColor Red
  exit $LASTEXITCODE
}

Write-Host ""
Write-Host "Uygulama derleniyor..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) {
  Write-Host "[HATA] Derleme basarisiz oldu." -ForegroundColor Red
  exit $LASTEXITCODE
}

Write-Host ""
Write-Host "Ne yapmak istersiniz?" -ForegroundColor Cyan
Write-Host "  1) Uygulamayi simdi baslat"
Write-Host "  2) Bagimsiz Windows Setup + Portable .exe olustur (release/ klasorune)"
$choice = Read-Host "Seciminiz (1 veya 2, varsayilan 1)"

if ($choice -eq "2") {
  npm run dist:win
  Write-Host "[OK] Kurulum dosyalari release\ klasorunde olusturuldu." -ForegroundColor Green
} else {
  npx electron .
}
