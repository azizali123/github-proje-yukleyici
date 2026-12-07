import { maskSecrets } from '../security/logger';

export type GitHubErrorCode =
  | 'unauthorized'
  | 'org_oauth_approval_required'
  | 'missing_workflow_scope'
  | 'actions_disabled'
  | 'private_pages_restricted'
  | 'pages_forbidden'
  | 'pages_unprocessable'
  | 'repo_already_exists'
  | 'rate_limited'
  | 'not_found'
  | 'validation_failed'
  | 'network_error'
  | 'server_error'
  | 'unknown';

export class GitHubApiError extends Error {
  constructor(
    public readonly code: GitHubErrorCode,
    public readonly status: number,
    public readonly title: string,
    message: string,
    public readonly actionHint: string,
    public readonly retryAfterSeconds?: number
  ) {
    super(maskSecrets(message));
    this.name = 'GitHubApiError';
  }
}

export function translateGitHubApiError(params: {
  status: number;
  endpoint: string;
  responseText?: string;
  responseJson?: { message?: string; errors?: Array<{ message?: string; code?: string }> };
  headers?: Headers;
}): GitHubApiError {
  const { status, endpoint, responseJson, headers } = params;
  const rawMessage = maskSecrets(
    responseJson?.message || params.responseText || `GitHub API hatası (HTTP ${status})`
  );
  const lower = rawMessage.toLowerCase();
  const detailMessages = (responseJson?.errors ?? [])
    .map((e) => e.message)
    .filter(Boolean)
    .join(' ');
  const combinedLower = `${lower} ${detailMessages.toLowerCase()}`;

  if (status === 401) {
    return new GitHubApiError(
      'unauthorized',
      401,
      'Oturum geçersiz veya iptal edilmiş',
      'GitHub kimlik doğrulaması reddedildi (HTTP 401). Token iptal edilmiş veya süresi dolmuş olabilir.',
      'Tekrar giriş yapın veya yeni bir Personal Access Token oluşturun.'
    );
  }

  const retryAfterHeader = headers?.get('retry-after');
  const rateRemaining = headers?.get('x-ratelimit-remaining');
  const rateReset = headers?.get('x-ratelimit-reset');
  if (
    status === 429 ||
    (status === 403 &&
      (rateRemaining === '0' ||
        lower.includes('rate limit') ||
        lower.includes('secondary rate limit')))
  ) {
    let retryAfterSeconds: number | undefined;
    if (retryAfterHeader && /^\d+$/.test(retryAfterHeader)) {
      retryAfterSeconds = Number(retryAfterHeader);
    } else if (rateReset && /^\d+$/.test(rateReset)) {
      retryAfterSeconds = Math.max(1, Number(rateReset) - Math.floor(Date.now() / 1000));
    }
    const resetText = rateReset && /^\d+$/.test(rateReset)
      ? new Date(Number(rateReset) * 1000).toLocaleTimeString('tr-TR')
      : undefined;

    return new GitHubApiError(
      'rate_limited',
      status,
      'GitHub API istek sınırına ulaşıldı',
      resetText
        ? `GitHub API hız sınırı aşıldı. Sınır yaklaşık ${resetText} saatinde sıfırlanacak.`
        : 'GitHub API hız sınırı aşıldı.',
      'Bir süre bekleyip işlemi yeniden deneyin.',
      retryAfterSeconds
    );
  }

  if (
    status === 403 &&
    (combinedLower.includes('oauth app access restrictions') ||
      combinedLower.includes('organization has enabled oauth') ||
      combinedLower.includes('saml'))
  ) {
    return new GitHubApiError(
      'org_oauth_approval_required',
      403,
      'Organizasyon OAuth App onayı gerekiyor',
      'Hedef GitHub organizasyonu üçüncü taraf OAuth App erişimini kısıtlamış ve yönetici onayı bekliyor.',
      'Organizasyon ayarlarından (Settings > Third-party access > OAuth application policy) uygulamayı onaylayın veya organizasyon için yetkilendirilmiş bir PAT kullanın.'
    );
  }

  if (
    status === 403 &&
    (combinedLower.includes('workflow') && combinedLower.includes('scope'))
  ) {
    return new GitHubApiError(
      'missing_workflow_scope',
      403,
      'Eksik workflow izni',
      'GitHub Actions workflow dosyası (.github/workflows/pages.yml) yüklenebilmesi için token üzerinde "workflow" izni gereklidir.',
      'Classic PAT kullanıyorsanız "workflow" kapsamını işaretleyip yeni token alın; OAuth girişinde workflow iznini onaylayın.'
    );
  }

  if (
    endpoint.includes('/pages') &&
    (status === 403 || status === 422) &&
    (combinedLower.includes('plan') ||
      combinedLower.includes('private') ||
      combinedLower.includes('upgrade') ||
      combinedLower.includes('not support github pages'))
  ) {
    return new GitHubApiError(
      'private_pages_restricted',
      status,
      'Özel (Private) repoda GitHub Pages kısıtı',
      'Mevcut GitHub planı özel (private) repolar için GitHub Pages yayınını desteklemiyor.',
      'Repoyu herkese açık (public) yapın veya GitHub Pro/Team/Enterprise planına geçin.'
    );
  }

  if (endpoint.includes('/actions') && status === 403 && combinedLower.includes('disabled')) {
    return new GitHubApiError(
      'actions_disabled',
      403,
      'GitHub Actions kapalı',
      'Bu repo veya organizasyonda GitHub Actions devre dışı bırakılmış.',
      'GitHub repo sayfasında Settings > Actions > General bölümünden Actions çalıştırmaya izin verin.'
    );
  }

  if (endpoint.includes('/pages') && status === 403) {
    return new GitHubApiError(
      'pages_forbidden',
      403,
      'GitHub Pages yapılandırma yetkisi yetersiz',
      `GitHub Pages etkinleştirilirken yetki hatası alındı: ${rawMessage}`,
      'Token izinlerinizde repo (veya fine-grained PAT için Pages: Read and write) bulunduğundan ve repo yönetici yetkiniz olduğundan emin olun.'
    );
  }

  if (endpoint.includes('/pages') && status === 422) {
    return new GitHubApiError(
      'pages_unprocessable',
      422,
      'GitHub Pages yapılandırması kabul edilmedi',
      `GitHub Pages API isteği reddedildi (HTTP 422): ${rawMessage}`,
      'Hedef dalın remote repoda mevcut olduğunu, kaynak klasörün yalnızca "/" veya "/docs" olduğunu veya workflow tabanlı yayında ilk push işleminin tamamlandığını kontrol edin.'
    );
  }

  if (
    status === 422 &&
    (combinedLower.includes('already exists') || combinedLower.includes('name already exists'))
  ) {
    return new GitHubApiError(
      'repo_already_exists',
      422,
      'Bu isimde bir repo zaten mevcut',
      'Seçilen hesap veya organizasyonda aynı isimde bir repository zaten var.',
      'Mevcut repoya güncelleme akışını kullanın veya farklı bir repo adı girin.'
    );
  }

  if (status === 404) {
    return new GitHubApiError(
      'not_found',
      404,
      'Kaynak bulunamadı',
      `İstenen GitHub kaynağı bulunamadı (${endpoint}).`,
      'Repo, dal veya organizasyon adını ve erişim izinlerinizi kontrol edin.'
    );
  }

  if (status === 422) {
    return new GitHubApiError(
      'validation_failed',
      422,
      'GitHub doğrulama hatası',
      `İstek GitHub tarafından reddedildi: ${rawMessage}`,
      'Girilen alanları kontrol edip tekrar deneyin.'
    );
  }

  if (status >= 500) {
    return new GitHubApiError(
      'server_error',
      status,
      'GitHub sunucu hatası',
      `GitHub API geçici bir sunucu hatası döndürdü (HTTP ${status}).`,
      'Kısa süre sonra işlemi tekrar deneyin.'
    );
  }

  return new GitHubApiError(
    'unknown',
    status,
    `GitHub API hatası (HTTP ${status})`,
    rawMessage,
    'Ağ bağlantınızı ve token izinlerinizi kontrol edip tekrar deneyin.'
  );
}
