export interface ExternalUrlValidationResult {
  allowed: boolean;
  requiresCustomDomainApproval?: boolean;
  hostname?: string;
  normalizedUrl?: string;
  reason?: string;
}

const DOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isValidGithubIoHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower.endsWith('.github.io')) return false;
  const prefix = lower.slice(0, -'.github.io'.length);
  if (prefix.length === 0) return false;
  // Support single-label user/org github.io hostnames (e.g. alice.github.io)
  return DOMAIN_LABEL_REGEX.test(prefix);
}

function isValidExternalDomain(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower.includes('.') || lower.startsWith('.') || lower.endsWith('.')) {
    return false;
  }
  const labels = lower.split('.');
  return labels.every((label) => DOMAIN_LABEL_REGEX.test(label));
}

export function validateExternalUrl(
  rawUrl: string,
  allowedCustomDomains: readonly string[] = []
): ExternalUrlValidationResult {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { allowed: false, reason: 'Geçersiz veya boş bağlantı.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reason: 'Bağlantı geçerli bir URL biçiminde değil.' };
  }

  if (parsed.protocol !== 'https:') {
    return {
      allowed: false,
      hostname: parsed.hostname || undefined,
      reason: `Yalnızca HTTPS bağlantıları açılabilir (alınan protokol: ${parsed.protocol}).`
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      hostname: parsed.hostname,
      reason: 'Kimlik bilgisi içeren bağlantılar güvenlik nedeniyle reddedildi.'
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const normalizedUrl = parsed.toString();

  if (hostname === 'github.com' || isValidGithubIoHostname(hostname)) {
    return {
      allowed: true,
      hostname,
      normalizedUrl
    };
  }

  const normalizedApproved = new Set(
    allowedCustomDomains
      .map((d) => d.trim().toLowerCase())
      .filter((d) => d.length > 0 && isValidExternalDomain(d))
  );

  if (normalizedApproved.has(hostname)) {
    return {
      allowed: true,
      hostname,
      normalizedUrl
    };
  }

  if (isValidExternalDomain(hostname)) {
    return {
      allowed: false,
      requiresCustomDomainApproval: true,
      hostname,
      normalizedUrl,
      reason: `"${hostname}" özel bir alan adıdır. Açmadan önce izinli listeye eklemek için kullanıcı onayı gerekir.`
    };
  }

  return {
    allowed: false,
    hostname,
    reason: `"${hostname}" geçerli ve izinli bir dış alan adı değil.`
  };
}
