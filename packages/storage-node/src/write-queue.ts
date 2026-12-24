import fs from 'node:fs/promises';
import path from 'node:path';

let tmpCounter = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FileWriteQueue {
  private readonly queues = new Map<string, Promise<void>>();

  enqueue<T>(filePath: string, task: () => Promise<T>): Promise<T> {
    const key = path.resolve(filePath);
    const prev = this.queues.get(key) ?? Promise.resolve();

    let resultPromise: Promise<T>;
    const nextChain = prev
      .catch(() => {
        // Keep queue alive if previous write failed
      })
      .then(() => task());

    resultPromise = nextChain;

    const cleanupChain = nextChain.then(
      () => undefined,
      () => undefined
    );
    this.queues.set(key, cleanupChain);

    cleanupChain.finally(() => {
      if (this.queues.get(key) === cleanupChain) {
        this.queues.delete(key);
      }
    });

    return resultPromise;
  }
}

export async function atomicWriteFile(
  filePath: string,
  data: string | Uint8Array
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });

  tmpCounter = (tmpCounter + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${tmpCounter}.tmp`;

  try {
    const handle = await fs.open(tmpPath, 'w');
    try {
      if (typeof data === 'string') {
        await handle.writeFile(data, 'utf8');
      } else {
        await handle.writeFile(data);
      }
      await handle.sync();
    } finally {
      await handle.close();
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException | undefined)?.code;
        if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
          await sleep(15 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  queue?: FileWriteQueue
): Promise<void> {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (queue) {
    return queue.enqueue(filePath, () => atomicWriteFile(filePath, json));
  }
  return atomicWriteFile(filePath, json);
}

export type ReadJsonResult<T> =
  | { ok: true; exists: true; data: T }
  | { ok: true; exists: false; data: null }
  | { ok: false; exists: true; error: Error };

export async function tryReadJson<T>(filePath: string): Promise<ReadJsonResult<T>> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const data = JSON.parse(raw) as T;
    return { ok: true, exists: true, data };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return { ok: true, exists: false, data: null };
    }
    return {
      ok: false,
      exists: true,
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
}
