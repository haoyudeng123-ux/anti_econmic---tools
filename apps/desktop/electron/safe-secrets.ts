import path from 'node:path';
import { maskApiKey, type SecretsFile } from '@anti-economic/core';
import { atomicWriteJson, FileWriteQueue, tryReadJson } from '@anti-economic/storage-node';
import { safeStorage } from 'electron';

const SECRETS_SCHEMA_VERSION = '1.0.0';

export class SafeSecretsStore {
  private readonly writeQueue = new FileWriteQueue();

  private getSecretsPath(dataRoot: string): string {
    return path.join(path.resolve(dataRoot), 'secrets.enc.json');
  }

  private async readSecretsFile(dataRoot: string): Promise<SecretsFile> {
    const filePath = this.getSecretsPath(dataRoot);
    const res = await tryReadJson<SecretsFile>(filePath);
    if (res.ok && res.exists && res.data && typeof res.data.encrypted_keys === 'object') {
      return {
        schema_version: res.data.schema_version || SECRETS_SCHEMA_VERSION,
        encrypted_keys: { ...res.data.encrypted_keys },
      };
    }
    return {
      schema_version: SECRETS_SCHEMA_VERSION,
      encrypted_keys: {},
    };
  }

  private ensureSafeStorageAvailable(): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        '系统安全密钥加密不可用（safeStorage 不可用），为保障安全拒绝以明文落盘 API Key。'
      );
    }
  }

  async saveKey(
    dataRoot: string,
    keyRef: string,
    plainApiKey: string
  ): Promise<{ keyRef: string; mask: string }> {
    const cleanRef = keyRef.trim();
    const cleanKey = plainApiKey.trim();
    if (!cleanRef) {
      throw new Error('keyRef 不能为空');
    }
    if (!cleanKey) {
      throw new Error('API Key 不能为空');
    }

    this.ensureSafeStorageAvailable();
    const encryptedBase64 = safeStorage.encryptString(cleanKey).toString('base64');
    const filePath = this.getSecretsPath(dataRoot);

    await this.writeQueue.enqueue(filePath, async () => {
      const current = await this.readSecretsFile(dataRoot);
      const next: SecretsFile = {
        schema_version: SECRETS_SCHEMA_VERSION,
        encrypted_keys: {
          ...current.encrypted_keys,
          [cleanRef]: encryptedBase64,
        },
      };
      await atomicWriteJson(filePath, next);
    });

    return {
      keyRef: cleanRef,
      mask: maskApiKey(cleanKey),
    };
  }

  async getKey(dataRoot: string, keyRef: string | undefined): Promise<string> {
    const cleanRef = (keyRef ?? '').trim();
    if (!cleanRef) return '';

    const current = await this.readSecretsFile(dataRoot);
    const cipherBase64 = current.encrypted_keys[cleanRef];
    if (!cipherBase64) return '';

    this.ensureSafeStorageAvailable();
    const cipherBuf = Buffer.from(cipherBase64, 'base64');
    return safeStorage.decryptString(cipherBuf);
  }

  async deleteKey(dataRoot: string, keyRef: string): Promise<void> {
    const cleanRef = keyRef.trim();
    if (!cleanRef) return;

    const filePath = this.getSecretsPath(dataRoot);
    await this.writeQueue.enqueue(filePath, async () => {
      const current = await this.readSecretsFile(dataRoot);
      if (!(cleanRef in current.encrypted_keys)) return;
      const nextKeys = { ...current.encrypted_keys };
      delete nextKeys[cleanRef];
      await atomicWriteJson(filePath, {
        schema_version: SECRETS_SCHEMA_VERSION,
        encrypted_keys: nextKeys,
      } satisfies SecretsFile);
    });
  }

  async getMasks(dataRoot: string): Promise<Record<string, string>> {
    const current = await this.readSecretsFile(dataRoot);
    const result: Record<string, string> = {};
    const canDecrypt = safeStorage.isEncryptionAvailable();

    for (const [ref, cipherBase64] of Object.entries(current.encrypted_keys)) {
      if (!cipherBase64) continue;
      if (!canDecrypt) {
        result[ref] = '****';
        continue;
      }
      try {
        const plain = safeStorage.decryptString(Buffer.from(cipherBase64, 'base64'));
        result[ref] = maskApiKey(plain);
      } catch {
        result[ref] = '****';
      }
    }
    return result;
  }
}
