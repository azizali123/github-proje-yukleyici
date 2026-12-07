export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  meta?: string;
}

const MASK_TOKEN = '[MASKELENDI]';
const MAX_RING_ENTRIES = 200;

const registeredSecrets = new Set<string>();
const ringBuffer: LogEntry[] = [];

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /(Authorization\s*[:=]\s*(?:Bearer|token)\s+)([^\s'",;]+)/gi,
  /(https?:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
  /(x-access-token:)([^\s@'"]+)/gi
];

export function registerSecret(secret: string | null | undefined): void {
  if (!secret) return;
  const trimmed = secret.trim();
  if (trimmed.length >= 6) {
    registeredSecrets.add(trimmed);
  }
}

export function unregisterSecret(secret: string | null | undefined): void {
  if (!secret) return;
  registeredSecrets.delete(secret.trim());
}

export function clearRegisteredSecrets(): void {
  registeredSecrets.clear();
}

export function maskSecrets(input: string): string {
  let output = input;

  for (const secret of registeredSecrets) {
    if (secret.length > 0 && output.includes(secret)) {
      output = output.split(secret).join(MASK_TOKEN);
    }
  }

  output = output.replace(SECRET_PATTERNS[0]!, MASK_TOKEN);
  output = output.replace(SECRET_PATTERNS[1]!, MASK_TOKEN);
  output = output.replace(SECRET_PATTERNS[2]!, `$1${MASK_TOKEN}`);
  output = output.replace(SECRET_PATTERNS[3]!, `$1${MASK_TOKEN}$3`);
  output = output.replace(SECRET_PATTERNS[4]!, `$1${MASK_TOKEN}`);

  return output;
}

export function serializeAndMask(meta: unknown): string | undefined {
  if (meta === undefined) return undefined;
  if (typeof meta === 'string') return maskSecrets(meta);
  if (meta instanceof Error) {
    return maskSecrets(`${meta.name}: ${meta.message}`);
  }
  try {
    return maskSecrets(JSON.stringify(meta));
  } catch {
    return maskSecrets(String(meta));
  }
}

function writeLog(level: LogLevel, message: string, meta?: unknown): LogEntry {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    message: maskSecrets(message),
    meta: serializeAndMask(meta)
  };

  ringBuffer.push(entry);
  if (ringBuffer.length > MAX_RING_ENTRIES) {
    ringBuffer.shift();
  }

  const line = entry.meta
    ? `[${entry.timestamp}] [${level.toUpperCase()}] ${entry.message} ${entry.meta}`
    : `[${entry.timestamp}] [${level.toUpperCase()}] ${entry.message}`;

  if (process.env.NODE_ENV !== 'test') {
    if (level === 'error') {
      process.stderr.write(`${line}\n`);
    } else if (level === 'warn') {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  }

  return entry;
}

export const logger = {
  debug: (message: string, meta?: unknown): LogEntry => writeLog('debug', message, meta),
  info: (message: string, meta?: unknown): LogEntry => writeLog('info', message, meta),
  warn: (message: string, meta?: unknown): LogEntry => writeLog('warn', message, meta),
  error: (message: string, meta?: unknown): LogEntry => writeLog('error', message, meta),
  getRecentLogs: (): readonly LogEntry[] => [...ringBuffer],
  clearLogs: (): void => {
    ringBuffer.length = 0;
  }
};
