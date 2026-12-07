const IGNORED_SCHEME_PREFIXES = ['http://', 'https://', '//', 'data:', 'mailto:', 'tel:', 'javascript:', 'blob:', '#'];

export function isLocalAssetReference(rawRef: string): boolean {
  const trimmed = rawRef.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return !IGNORED_SCHEME_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function extractHtmlAssetUrls(html: string): string[] {
  const refs = new Set<string>();

  // <script src="...">, <img src="...">, <source src="...">, <video src="..." poster="...">, <audio src="...">
  const srcRegex = /<(?:script|img|source|video|audio)\b[^>]*?\b(?:src|poster)\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = srcRegex.exec(html)) !== null) {
    const ref = match[1]!.trim();
    if (isLocalAssetReference(ref)) refs.add(ref);
  }

  // <link rel="stylesheet|icon|manifest|modulepreload|preload|apple-touch-icon" href="...">
  const linkTagRegex = /<link\b([^>]+)>/gi;
  while ((match = linkTagRegex.exec(html)) !== null) {
    const attrs = match[1]!;
    const relMatch = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!hrefMatch) continue;
    const rel = (relMatch?.[1] ?? '').toLowerCase();
    const isAssetRel =
      !rel ||
      rel.includes('stylesheet') ||
      rel.includes('icon') ||
      rel.includes('manifest') ||
      rel.includes('preload') ||
      rel.includes('modulepreload');
    if (isAssetRel && isLocalAssetReference(hrefMatch[1]!)) {
      refs.add(hrefMatch[1]!.trim());
    }
  }

  return Array.from(refs);
}

export function extractCssAssetUrls(css: string): string[] {
  const refs = new Set<string>();

  const urlRegex = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRegex.exec(css)) !== null) {
    const ref = match[1]!.trim();
    if (isLocalAssetReference(ref)) refs.add(ref);
  }

  const importRegex = /@import\s+(?:url\(\s*)?['"]([^'"]+)['"]\s*\)?/gi;
  while ((match = importRegex.exec(css)) !== null) {
    const ref = match[1]!.trim();
    if (isLocalAssetReference(ref)) refs.add(ref);
  }

  return Array.from(refs);
}

export function resolveAssetUrl(assetRef: string, baseUrl: string): string {
  return new URL(assetRef, baseUrl).toString();
}

export function isSameOriginUrl(candidateUrl: string, targetUrl: string): boolean {
  try {
    return new URL(candidateUrl).origin === new URL(targetUrl).origin;
  } catch {
    return false;
  }
}
