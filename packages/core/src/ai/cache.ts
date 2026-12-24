import type { AiCacheEntry, AiCacheFile, AiTaskType } from '../types/index.js';

export const AI_CACHE_SCHEMA_VERSION = '1.0.0' as const;
export const DEFAULT_AI_CACHE_MAX_ENTRIES = 2000;

export function createEmptyAiCacheFile(
  maxEntries: number = DEFAULT_AI_CACHE_MAX_ENTRIES,
  nowIso: string = new Date().toISOString()
): AiCacheFile {
  return {
    schema_version: AI_CACHE_SCHEMA_VERSION,
    max_entries: maxEntries,
    entries: [],
    updated_at: nowIso,
  };
}

export function normalizeCacheText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface BuildAiCacheKeyParams {
  taskType: AiTaskType;
  normalizedText: string;
  targetLang?: string;
  style?: string;
  glossaryHash?: string;
  modelId?: string;
}

export function buildAiCacheKey(params: BuildAiCacheKeyParams): string {
  const canonical = [
    params.taskType,
    params.targetLang ?? '',
    params.style ?? '',
    params.glossaryHash ?? '',
    params.modelId ?? '',
    normalizeCacheText(params.normalizedText),
  ].join('\u0001');

  const h1 = fnv1a32(canonical, 0x811c9dc5);
  const h2 = fnv1a32(`${canonical.length}:${canonical}`, 0x9e3779b9);
  return `${params.taskType}_${canonical.length}_${h1}${h2}`;
}

export type AiCacheLookupResult<T = unknown> =
  | { hit: true; value: T; entry: AiCacheEntry }
  | { hit: false };

export class AiResponseCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, AiCacheEntry>();
  private updatedAt: string;

  constructor(
    initialFile?: AiCacheFile | null,
    maxEntries: number = DEFAULT_AI_CACHE_MAX_ENTRIES
  ) {
    const resolvedMax =
      initialFile && typeof initialFile.max_entries === 'number' && initialFile.max_entries > 0
        ? Math.floor(initialFile.max_entries)
        : maxEntries;
    this.maxEntries = Math.max(1, resolvedMax);
    this.updatedAt = initialFile?.updated_at || new Date().toISOString();

    if (initialFile && Array.isArray(initialFile.entries)) {
      const sorted = [...initialFile.entries].sort((a, b) =>
        (a.lastAccessedAt || a.createdAt || '').localeCompare(b.lastAccessedAt || b.createdAt || '')
      );
      for (const entry of sorted) {
        if (!entry || typeof entry.key !== 'string' || !entry.key) continue;
        this.map.set(entry.key, { ...entry });
      }
      this.evictOverflow();
    }
  }

  static fromFile(
    file?: AiCacheFile | null,
    maxEntries: number = DEFAULT_AI_CACHE_MAX_ENTRIES
  ): AiResponseCache {
    return new AiResponseCache(file, maxEntries);
  }

  get size(): number {
    return this.map.size;
  }

  get capacity(): number {
    return this.maxEntries;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get<T = unknown>(key: string): AiCacheLookupResult<T> {
    const existing = this.map.get(key);
    if (!existing) {
      return { hit: false };
    }
    const nowIso = new Date().toISOString();
    const touched: AiCacheEntry = {
      ...existing,
      lastAccessedAt: nowIso,
    };
    this.map.delete(key);
    this.map.set(key, touched);
    return {
      hit: true,
      value: touched.value as T,
      entry: touched,
    };
  }

  set<T = unknown>(
    key: string,
    value: T,
    meta: { taskType: AiTaskType; modelId: string }
  ): AiCacheEntry {
    const nowIso = new Date().toISOString();
    const prev = this.map.get(key);
    const entry: AiCacheEntry = {
      key,
      taskType: meta.taskType,
      value,
      modelId: meta.modelId,
      createdAt: prev?.createdAt ?? nowIso,
      lastAccessedAt: nowIso,
    };
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, entry);
    this.evictOverflow();
    this.updatedAt = nowIso;
    return entry;
  }

  delete(key: string): boolean {
    const removed = this.map.delete(key);
    if (removed) {
      this.updatedAt = new Date().toISOString();
    }
    return removed;
  }

  clear(): void {
    this.map.clear();
    this.updatedAt = new Date().toISOString();
  }

  toFile(): AiCacheFile {
    return {
      schema_version: AI_CACHE_SCHEMA_VERSION,
      max_entries: this.maxEntries,
      entries: Array.from(this.map.values()),
      updated_at: this.updatedAt,
    };
  }

  private evictOverflow(): void {
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }
}
