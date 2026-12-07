import { logger, registerSecret } from '../security/logger';

export type DeviceFlowErrorCode =
  | 'missing_client_id'
  | 'expired_token'
  | 'access_denied'
  | 'incorrect_device_code'
  | 'cancelled'
  | 'request_failed';

export class DeviceFlowError extends Error {
  constructor(
    public readonly code: DeviceFlowErrorCode,
    message: string,
    public readonly actionHint?: string
  ) {
    super(message);
    this.name = 'DeviceFlowError';
  }
}

export interface DeviceFlowStartResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceFlowPollStatus {
  state: 'pending' | 'slow_down' | 'completed';
  intervalSeconds: number;
  message: string;
}

export interface DeviceFlowTokenResult {
  accessToken: string;
  tokenType: string;
  scope: string;
}

const DEFAULT_OAUTH_BASE = 'https://github.com';

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DeviceFlowError('cancelled', 'Cihaz akışı kullanıcı tarafından iptal edildi.'));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DeviceFlowError('cancelled', 'Cihaz akışı kullanıcı tarafından iptal edildi.'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function startDeviceFlow(options: {
  clientId: string;
  scope: string;
  oauthBaseUrl?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<DeviceFlowStartResult> {
  const clientId = options.clientId.trim();
  if (!clientId) {
    throw new DeviceFlowError(
      'missing_client_id',
      'GitHub OAuth Client ID yapılandırılmamış.',
      '.env dosyasına GITHUB_CLIENT_ID değerini ekleyin (OAuth App ayarlarında "Enable Device Flow" açık olmalıdır) veya Personal Access Token ile giriş yapın.'
    );
  }

  const baseUrl = (options.oauthBaseUrl ?? DEFAULT_OAUTH_BASE).replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;

  const body = new URLSearchParams({
    client_id: clientId,
    scope: options.scope
  });

  const response = await fetchFn(`${baseUrl}/login/device/code`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'GitHub-Proje-Yukleyici'
    },
    body: body.toString(),
    signal: options.signal
  });

  if (!response.ok) {
    throw new DeviceFlowError(
      'request_failed',
      `GitHub cihaz kodu alınamadı (HTTP ${response.status}).`,
      'OAuth App Client ID değerini ve "Enable Device Flow" ayarını kontrol edin.'
    );
  }

  const data = (await response.json()) as {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
    error_description?: string;
  };

  if (data.error || !data.device_code || !data.user_code || !data.verification_uri) {
    throw new DeviceFlowError(
      'request_failed',
      data.error_description || data.error || 'GitHub cihaz akışı başlatılamadı.',
      'GitHub OAuth App ayarlarında "Enable Device Flow" seçeneğinin işaretli olduğundan emin olun.'
    );
  }

  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 900,
    interval: typeof data.interval === 'number' && data.interval > 0 ? data.interval : 5
  };
}

export async function pollDeviceFlowToken(options: {
  clientId: string;
  deviceCode: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  oauthBaseUrl?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowImpl?: () => number;
  onStatus?: (status: DeviceFlowPollStatus) => void;
}): Promise<DeviceFlowTokenResult> {
  const baseUrl = (options.oauthBaseUrl ?? DEFAULT_OAUTH_BASE).replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const sleepFn = options.sleepImpl ?? defaultSleep;
  const nowFn = options.nowImpl ?? Date.now;

  let currentInterval = Math.max(1, options.intervalSeconds);
  const deadline = nowFn() + options.expiresInSeconds * 1000;
  const maxPolls = 600; // Deterministic upper bound

  for (let attempt = 0; attempt < maxPolls; attempt++) {
    if (options.signal?.aborted) {
      throw new DeviceFlowError('cancelled', 'Cihaz akışı iptal edildi.');
    }

    if (nowFn() >= deadline) {
      throw new DeviceFlowError(
        'expired_token',
        'Doğrulama kodunun süresi doldu.',
        'Yeni bir cihaz kodu oluşturup tarayıcıda tekrar onaylayın.'
      );
    }

    await sleepFn(currentInterval * 1000, options.signal);

    if (options.signal?.aborted) {
      throw new DeviceFlowError('cancelled', 'Cihaz akışı iptal edildi.');
    }

    const body = new URLSearchParams({
      client_id: options.clientId.trim(),
      device_code: options.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    });

    const response = await fetchFn(`${baseUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'GitHub-Proje-Yukleyici'
      },
      body: body.toString(),
      signal: options.signal
    });

    if (!response.ok) {
      throw new DeviceFlowError(
        'request_failed',
        `Token sorgulama isteği başarısız oldu (HTTP ${response.status}).`,
        'Ağ bağlantınızı kontrol edip tekrar deneyin.'
      );
    }

    const data = (await response.json()) as {
      access_token?: string;
      token_type?: string;
      scope?: string;
      error?: string;
      error_description?: string;
      interval?: number;
    };

    if (data.access_token) {
      registerSecret(data.access_token);
      options.onStatus?.({
        state: 'completed',
        intervalSeconds: currentInterval,
        message: 'GitHub yetkilendirmesi tamamlandı.'
      });
      return {
        accessToken: data.access_token,
        tokenType: data.token_type ?? 'bearer',
        scope: data.scope ?? ''
      };
    }

    switch (data.error) {
      case 'authorization_pending':
        options.onStatus?.({
          state: 'pending',
          intervalSeconds: currentInterval,
          message: 'Tarayıcıda GitHub onayı bekleniyor...'
        });
        continue;

      case 'slow_down': {
        const nextInterval =
          typeof data.interval === 'number' && data.interval > currentInterval
            ? data.interval
            : currentInterval + 5;
        currentInterval = nextInterval;
        logger.info(`Device Flow slow_down alındı; bekleme aralığı ${currentInterval} sn yapıldı.`);
        options.onStatus?.({
          state: 'slow_down',
          intervalSeconds: currentInterval,
          message: `GitHub hız sınırı nedeniyle bekleme aralığı ${currentInterval} saniyeye çıkarıldı.`
        });
        continue;
      }

      case 'expired_token':
        throw new DeviceFlowError(
          'expired_token',
          'Doğrulama kodunun süresi doldu.',
          'Yeni bir kod alarak giriş işlemini yeniden başlatın.'
        );

      case 'access_denied':
        throw new DeviceFlowError(
          'access_denied',
          'GitHub yetkilendirmesi reddedildi.',
          'Uygulamayı kullanabilmek için yetkilendirme ekranında erişim izni vermeniz gerekir.'
        );

      case 'incorrect_device_code':
        throw new DeviceFlowError(
          'incorrect_device_code',
          'Geçersiz cihaz kodu.',
          'Giriş akışını yeniden başlatın.'
        );

      default:
        throw new DeviceFlowError(
          'request_failed',
          data.error_description || data.error || 'Bilinmeyen OAuth cihaz akışı hatası.'
        );
    }
  }

  throw new DeviceFlowError(
    'expired_token',
    'Doğrulama bekleme üst sınırına ulaşıldı.',
    'Lütfen giriş işlemini yeniden başlatın.'
  );
}
