import { ProjectDetectionResult } from '../project-detector/detector';

export type PagesStrategyType = 'branch' | 'workflow' | 'copy-to-docs' | 'none';

export interface PagesStrategyPlan {
  strategy: PagesStrategyType;
  branchSourcePath?: '/' | '/docs';
  workflowUploadPath?: string;
  basePath: string;
  isUserOrOrgRootSite: boolean;
  needsNojekyll: boolean;
  canInjectBaseViaCli: boolean;
  requiresSourceConfigPatch: boolean;
  warnings: string[];
  reason: string;
}

const ALLOWED_BRANCH_SOURCES = new Set<string>(['/', '/docs']);

/**
 * Strictly enforces GitHub Pages branch source rule: ONLY "/" or "/docs".
 * /dist, /build, /public are NEVER permitted as branch sources.
 */
export function validateBranchPagesSource(sourcePath: string): '/' | '/docs' {
  const normalized = sourcePath.trim();
  if (!ALLOWED_BRANCH_SOURCES.has(normalized)) {
    throw new Error(
      `Geçersiz GitHub Pages branch kaynak klasörü: "${sourcePath}". Branch tabanlı yayında yalnızca "/" veya "/docs" seçilebilir; /dist, /build veya /public asla doğrudan kaynak yapılamaz.`
    );
  }
  return normalized as '/' | '/docs';
}

export function computeBasePath(owner: string, repo: string): {
  basePath: string;
  isUserOrOrgRootSite: boolean;
} {
  const isRoot = repo.trim().toLowerCase() === `${owner.trim().toLowerCase()}.github.io`;
  return {
    basePath: isRoot ? '/' : `/${repo.trim()}/`,
    isUserOrOrgRootSite: isRoot
  };
}

export function choosePagesStrategy(
  detection: ProjectDetectionResult,
  options: {
    owner: string;
    repo: string;
    preferredStrategy?: PagesStrategyType;
    requestedBranchSource?: string;
  }
): PagesStrategyPlan {
  const { basePath, isUserOrOrgRootSite } = computeBasePath(options.owner, options.repo);
  const warnings = [...detection.warnings];

  if (!detection.hasWebUi || detection.framework === 'non-web') {
    return {
      strategy: 'none',
      basePath,
      isUserOrOrgRootSite,
      needsNojekyll: false,
      canInjectBaseViaCli: false,
      requiresSourceConfigPatch: false,
      warnings,
      reason: 'Web arayüzü bulunamadı; GitHub Pages adımı atlanacak.'
    };
  }

  if (options.requestedBranchSource !== undefined) {
    validateBranchPagesSource(options.requestedBranchSource);
  }

  // Pure static site at root or /docs
  if (detection.framework === 'static-root' || detection.framework === 'static-docs') {
    const branchSourcePath: '/' | '/docs' = detection.framework === 'static-docs' ? '/docs' : '/';

    // If web assets are tracked in Git LFS, workflow with lfs: true is safer than branch deploy
    if (detection.hasWebLfsAssets && options.preferredStrategy !== 'branch') {
      return {
        strategy: 'workflow',
        workflowUploadPath: branchSourcePath === '/docs' ? 'docs' : '.',
        basePath,
        isUserOrOrgRootSite,
        needsNojekyll: false,
        canInjectBaseViaCli: false,
        requiresSourceConfigPatch: false,
        warnings,
        reason: 'Git LFS web varlıkları nedeniyle actions/checkout (lfs: true) ile workflow yayını seçildi.'
      };
    }

    return {
      strategy: 'branch',
      branchSourcePath,
      basePath,
      isUserOrOrgRootSite,
      needsNojekyll: true, // Always add .nojekyll for branch deploys to prevent _* 404s
      canInjectBaseViaCli: false,
      requiresSourceConfigPatch: false,
      warnings,
      reason:
        branchSourcePath === '/'
          ? 'Kök dizinde hazır statik site bulunduğu için branch tabanlı yayın ("/") seçildi.'
          : '/docs klasöründe hazır statik site bulunduğu için branch tabanlı yayın ("/docs") seçildi.'
    };
  }

  // Prebuilt static output in /dist or /build
  if (detection.framework === 'prebuilt-static') {
    if (detection.outputDirIsGitignored) {
      warnings.push(
        `Çıktı klasörü ("${detection.outputDir}") .gitignore içinde olduğu için branch tabanlı yayın 404 verecektir. Build script'i ekleyip GitHub Actions workflow kullanmanız önerilir.`
      );
    }

    if (options.preferredStrategy === 'copy-to-docs') {
      return {
        strategy: 'copy-to-docs',
        branchSourcePath: '/docs',
        basePath,
        isUserOrOrgRootSite,
        needsNojekyll: true,
        canInjectBaseViaCli: false,
        requiresSourceConfigPatch: false,
        warnings,
        reason: `Kullanıcı onayıyla /${detection.outputDir} çıktısı /docs klasörüne kopyalanıp branch tabanlı yayınlanacak.`
      };
    }

    return {
      strategy: 'workflow',
      workflowUploadPath: detection.outputDir ?? 'dist',
      basePath,
      isUserOrOrgRootSite,
      needsNojekyll: false,
      canInjectBaseViaCli: false,
      requiresSourceConfigPatch: false,
      warnings,
      reason: `Hazır /${detection.outputDir} çıktısı doğrudan branch kaynağı yapılamayacağı için GitHub Actions artifact yayını seçildi.`
    };
  }

  // Build-required projects (Vite, CRA, Next, Astro, SvelteKit, Vue CLI, Angular, Docusaurus, VitePress)
  if (options.preferredStrategy === 'branch') {
    if (detection.outputDirIsGitignored) {
      warnings.push(
        `Çıktı klasörü ("${detection.outputDir}") .gitignore içinde olduğundan branch tabanlı yayın reddedildi (404 verir). GitHub Actions workflow stratejisi zorunlu olarak seçildi.`
      );
    } else if (detection.framework === 'next-static') {
      // Branch deploy of static export with _next requires .nojekyll
      return {
        strategy: 'branch',
        branchSourcePath: '/docs',
        basePath,
        isUserOrOrgRootSite,
        needsNojekyll: true,
        canInjectBaseViaCli: false,
        requiresSourceConfigPatch: !isUserOrOrgRootSite && !detection.hasBasePathConfigured,
        warnings,
        reason: 'Next.js statik export branch stratejisinde _next varlıkları için .nojekyll eklenecektir.'
      };
    }
  }

  const cliSupportedFrameworks = new Set(['vite', 'cra', 'astro', 'angular', 'vitepress']);
  const canInjectBaseViaCli = cliSupportedFrameworks.has(detection.framework);
  const requiresSourceConfigPatch =
    !isUserOrOrgRootSite && !canInjectBaseViaCli && !detection.hasBasePathConfigured;

  if (requiresSourceConfigPatch) {
    warnings.push(
      `${detection.displayName} projesinde alt yol (${basePath}) ayarı kaynak yapılandırma dosyasında bulunamadı. Yükleme öncesi diff onayı ile ayarlanması önerilir.`
    );
  }

  return {
    strategy: 'workflow',
    workflowUploadPath: detection.outputDir ?? 'dist',
    basePath,
    isUserOrOrgRootSite,
    needsNojekyll: false, // Not needed for Actions workflow deployment
    canInjectBaseViaCli,
    requiresSourceConfigPatch,
    warnings,
    reason: `Build gerektiren ${detection.displayName} projesi için GitHub Actions workflow yayını seçildi.`
  };
}
