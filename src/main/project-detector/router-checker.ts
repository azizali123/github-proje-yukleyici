import fs from 'node:fs';
import path from 'node:path';

export interface RouterDetectionResult {
  usesHistoryRouter: boolean;
  routerType: 'react-router' | 'vue-router' | 'angular-router' | 'sveltekit' | 'none';
  hasBasenameConfig: boolean;
  sourceFilesChecked: number;
  warnings: string[];
}

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue', '.svelte']);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.vite', 'coverage']);

function collectSourceFiles(rootDir: string, maxFiles = 200): string[] {
  const results: string[] = [];

  function walk(dir: string): void {
    if (results.length >= maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          walk(path.join(dir, entry.name));
        }
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(path.join(dir, entry.name));
      }
    }
  }

  walk(rootDir);
  return results;
}

export function detectSpaRouter(projectDir: string): RouterDetectionResult {
  const files = collectSourceFiles(projectDir);
  let usesHistoryRouter = false;
  let routerType: RouterDetectionResult['routerType'] = 'none';
  let hasBasenameConfig = false;

  for (const filePath of files) {
    let content = '';
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    if (/\b(BrowserRouter|createBrowserRouter)\b/.test(content)) {
      usesHistoryRouter = true;
      routerType = 'react-router';
      if (/\bbasename\s*[=:]/.test(content)) {
        hasBasenameConfig = true;
      }
    } else if (/\bcreateWebHistory\b/.test(content)) {
      usesHistoryRouter = true;
      routerType = 'vue-router';
      if (/createWebHistory\s*\(\s*[^)\s]/.test(content)) {
        hasBasenameConfig = true;
      }
    } else if (/RouterModule\.forRoot\b/.test(content) && !/useHash\s*:\s*true/.test(content)) {
      usesHistoryRouter = true;
      routerType = 'angular-router';
      hasBasenameConfig = true; // Angular uses --base-href
    }
  }

  const warnings: string[] = [];
  if (usesHistoryRouter) {
    if (!hasBasenameConfig && (routerType === 'react-router' || routerType === 'vue-router')) {
      warnings.push(
        `${routerType === 'react-router' ? 'BrowserRouter' : 'Vue Router (createWebHistory)'} tespit edildi ancak "basename" ayarı (örn. import.meta.env.BASE_URL) bulunamadı. Alt yol (/<repo>/) üzerinde uygulamanın kendi 404 ekranı görünebilir.`
      );
    }
    warnings.push(
      'SPA history-mode yönlendirme tespit edildi: derin bağlantılarda sayfa yenilenirse GitHub Pages 404 döndürür. HashRouter kullanabilir veya build sonrası index.html dosyasını 404.html olarak kopyalayabilirsiniz (Not: 404.html yöntemi sayfayı açar ancak HTTP durum kodu yine 404 döner).'
    );
  }

  return {
    usesHistoryRouter,
    routerType,
    hasBasenameConfig,
    sourceFilesChecked: files.length,
    warnings
  };
}
