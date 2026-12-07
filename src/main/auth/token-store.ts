import fs from 'node:fs';
import path from 'node:path';
import { logger, registerSecret, unregisterSecret } from '../security/logger';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export type AuthMethod = 'device-flow' | 'classic-pat' | 'fine-grained-pat';
export type PersistenceMode = 'encrypted' | 'memory-only';

export interface StoredAuthRecord {
  token: string;
  method: AuthMethod;
  savedAt: string;
}

export interface SaveTokenResult {
  persisted: boolean;
  persistenceMode: PersistenceMode;
  warning?: string;
}

export const MEMORY_ONLY_WARNING =
  'İşletim sistemi şifreleme anahtarlığı (safeStorage) kullanılamıyor. Token diske yazılmadı; yalnızca bu oturum boyunca bellekte tutulacak ve uygulama kapandığında silinecektir.';

export class TokenStore {
  private memoryRecord: StoredAuthRecord | null = null;
  private persistenceMode: PersistenceMode = 'memory-only';

  constructor(
    private readonly filePath: string,
    private readonly safeStorage: SafeStorageLike
  ) {}

  getPersistenceMode(): PersistenceMode {
    return this.persistenceMode;
  }

  save(record: StoredAuthRecord): SaveTokenResult {
    if (this.memoryRecord?.token) {
      unregisterSecret(this.memoryRecord.token);
    }

    this.memoryRecord = { ...record };
    registerSecret(record.token);

    let encryptionAvailable = false;
    try {
      encryptionAvailable = this.safeStorage.isEncryptionAvailable();
    } catch {
      encryptionAvailable = false;
    }

    if (!encryptionAvailable) {
      this.persistenceMode = 'memory-only';
      this.removeFileSafely();
      logger.warn('safeStorage kullanılamadığı için token yalnızca bellekte tutuluyor.');
      return {
        persisted: false,
        persistenceMode: 'memory-only',
        warning: MEMORY_ONLY_WARNING
      };
    }

    const payload = JSON.stringify(record);
    const encrypted = this.safeStorage.encryptString(payload);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, encrypted.toString('base64'), {
      encoding: 'utf8',
      mode: 0o600
    });
    this.persistenceMode = 'encrypted';

    return {
      persisted: true,
      persistenceMode: 'encrypted'
    };
  }

  load(): { record: StoredAuthRecord | null; persistenceMode: PersistenceMode; warning?: string } {
    if (this.memoryRecord) {
      return {
        record: { ...this.memoryRecord },
        persistenceMode: this.persistenceMode,
        warning: this.persistenceMode === 'memory-only' ? MEMORY_ONLY_WARNING : undefined
      };
    }

    let encryptionAvailable = false;
    try {
      encryptionAvailable = this.safeStorage.isEncryptionAvailable();
    } catch {
      encryptionAvailable = false;
    }

    if (!encryptionAvailable) {
      this.persistenceMode = 'memory-only';
      return {
        record: null,
        persistenceMode: 'memory-only',
        warning: MEMORY_ONLY_WARNING
      };
    }

    if (!fs.existsSync(this.filePath)) {
      this.persistenceMode = 'encrypted';
      return { record: null, persistenceMode: 'encrypted' };
    }

    try {
      const encoded = fs.readFileSync(this.filePath, 'utf8').trim();
      if (!encoded) {
        return { record: null, persistenceMode: 'encrypted' };
      }
      const decrypted = this.safeStorage.decryptString(Buffer.from(encoded, 'base64'));
      const parsed = JSON.parse(decrypted) as Partial<StoredAuthRecord>;
      if (!parsed.token || !parsed.method) {
        this.removeFileSafely();
        return { record: null, persistenceMode: 'encrypted' };
      }

      const record: StoredAuthRecord = {
        token: parsed.token,
        method: parsed.method,
        savedAt: parsed.savedAt ?? new Date().toISOString()
      };
      this.memoryRecord = record;
      this.persistenceMode = 'encrypted';
      registerSecret(record.token);
      return { record: { ...record }, persistenceMode: 'encrypted' };
    } catch (err) {
      logger.warn('Şifrelenmiş oturum dosyası okunamadı, sıfırlanıyor.', err);
      this.removeFileSafely();
      return { record: null, persistenceMode: 'encrypted' };
    }
  }

  clear(): void {
    if (this.memoryRecord?.token) {
      unregisterSecret(this.memoryRecord.token);
    }
    this.memoryRecord = null;
    this.removeFileSafely();
  }

  private removeFileSafely(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        fs.unlinkSync(this.filePath);
      }
    } catch {
      // Ignore unlink errors
    }
  }
}
