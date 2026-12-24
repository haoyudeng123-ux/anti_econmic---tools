import type {
  AiHttpRequest,
  AiHttpResponse,
  AiProviderConfig,
  AiProviderId,
  AiSessionUsageSummary,
  AiTokenUsage,
  AiTransport,
} from '../types/index.js';
import { buildAnthropicRequest, parseAnthropicResponse } from './protocols/anthropic.js';
import { ProtocolHttpError, type AiChatRequest } from './protocols/common.js';
import { buildGeminiRequest, parseGeminiResponse } from './protocols/gemini.js';
import {
  buildOllamaChatRequest,
  buildOllamaTagsRequest,
  DEFAULT_OLLAMA_BASE_URL,
  parseOllamaChatResponse,
  parseOllamaTagsResponse,
} from './protocols/ollama.js';
import {
  buildOpenAiCompatibleRequest,
  parseOpenAiCompatibleResponse,
} from './protocols/openai.js';

export const DEFAULT_PAPER_MAX_CHARS = 12_000;

export class OfflineModeBlockedError extends Error {
  readonly code = 'OFFLINE_MODE_BLOCKED';
  readonly provider: AiProviderId;
  readonly url: string;

  constructor(provider: AiProviderId, url: string, reason?: string) {
    super(
      reason ??
        `当前处于离线模式，已拦截向 ${provider} (${url}) 发起的网络请求。请关闭离线模式、使用本地回环模型（如 Ollama / LM Studio），或使用离线剪贴板提示词兜底功能。`
    );
    this.name = 'OfflineModeBlockedError';
    this.provider = provider;
    this.url = url;
  }
}

export class AiRequestError extends Error {
  readonly provider: AiProviderId;
  readonly status?: number;

  constructor(provider: AiProviderId, message: string, status?: number) {
    super(message);
    this.name = 'AiRequestError';
    this.provider = provider;
    this.status = status;
  }
}

export function maskApiKey(key: string | undefined | null): string {
  const trimmed = (key ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

export function sanitizeErrorMessage(
  message: string,
  secrets: ReadonlyArray<string | undefined | null> = []
): string {
  let sanitized = message;
  for (const secret of secrets) {
    const trimmed = (secret ?? '').trim();
    if (trimmed.length >= 4) {
      sanitized = sanitized.split(trimmed).join(maskApiKey(trimmed));
    }
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._\-]{6,}/gi, 'Bearer ****')
    .replace(/\bsk-[A-Za-z0-9_\-]{6,}/g, 'sk-****')
    .replace(/\bAIza[A-Za-z0-9_\-]{6,}/g, 'AIza****')
    .replace(/(x-(?:goog-)?api-key\s*[:=]\s*)([^\s,;]+)/gi, '$1****');
  return sanitized;
}

export function isLocalLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export interface TruncatedPaperText {
  text: string;
  truncated: boolean;
  originalLength: number;
  keptChars: number;
}

export function truncatePaperTextWithMeta(
  text: string,
  maxChars: number = DEFAULT_PAPER_MAX_CHARS
): TruncatedPaperText {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_PAPER_MAX_CHARS;
  const originalLength = text.length;
  if (originalLength <= limit) {
    return {
      text,
      truncated: false,
      originalLength,
      keptChars: originalLength,
    };
  }
  const clipped = text.slice(0, limit);
  const marker = `\n\n[内容已截断：原文共 ${originalLength} 字符，已按上限 ${limit} 字符截取正文前 ${limit} 字符]`;
  return {
    text: `${clipped}${marker}`,
    truncated: true,
    originalLength,
    keptChars: limit,
  };
}

export function truncatePaperText(
  text: string,
  maxChars: number = DEFAULT_PAPER_MAX_CHARS
): string {
  return truncatePaperTextWithMeta(text, maxChars).text;
}

function extractBalancedJsonCandidates(input: string): string[] {
  const candidates: string[] = [];
  const MAX_SCAN_STEPS = 250_000;
  let totalSteps = 0;
  let i = 0;
  while (i < input.length && totalSteps < MAX_SCAN_STEPS) {
    const ch = input[i];
    if (ch !== '{' && ch !== '[') {
      i += 1;
      totalSteps += 1;
      continue;
    }

    const stack: string[] = [ch === '{' ? '}' : ']'];
    let inString = false;
    let escaped = false;
    let j = i + 1;
    let matchedEnd = -1;

    while (j < input.length && totalSteps < MAX_SCAN_STEPS) {
      totalSteps += 1;
      const c = input[j];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          inString = false;
        }
      } else {
        if (c === '"') {
          inString = true;
        } else if (c === '{') {
          stack.push('}');
        } else if (c === '[') {
          stack.push(']');
        } else if (c === '}' || c === ']') {
          const expected = stack.pop();
          if (c !== expected) {
            break;
          }
          if (stack.length === 0) {
            matchedEnd = j;
            break;
          }
        }
      }
      j += 1;
    }

    if (matchedEnd !== -1) {
      candidates.push(input.slice(i, matchedEnd + 1));
      i = matchedEnd + 1;
    } else {
      i += 1;
    }
  }
  return candidates;
}

export function parseAiJsonResponse<T = unknown>(
  rawText: string,
  validator?: (value: unknown) => value is T
): T {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('AI 响应为空，无法解析 JSON');
  }

  const attempts: string[] = [trimmed];

  // Extract any fenced ```json ... ``` or ``` ... ``` blocks first
  const fenceRegex = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const inner = match[1]?.trim();
    if (inner) {
      attempts.push(inner);
      for (const candidate of extractBalancedJsonCandidates(inner)) {
        attempts.push(candidate);
      }
    }
  }

  // Fallback: extract balanced JSON objects/arrays directly from raw text
  for (const candidate of extractBalancedJsonCandidates(trimmed)) {
    attempts.push(candidate);
  }

  let lastParseError: string | null = null;
  for (const candidate of attempts) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (validator && !validator(parsed)) {
        lastParseError = 'JSON 结构校验未通过';
        continue;
      }
      return parsed as T;
    } catch (err) {
      lastParseError = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(`无法从 AI 响应中提取有效 JSON：${lastParseError ?? '格式不匹配'}`);
}

export class FetchAiTransport implements AiTransport {
  async request(req: AiHttpRequest, signal?: AbortSignal): Promise<AiHttpResponse> {
    if (typeof globalThis.fetch !== 'function') {
      throw new Error('当前运行环境缺少全局 fetch 实现，请注入自定义 AiTransport');
    }
    const response = await globalThis.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal,
    });
    const bodyText = await response.text();
    return {
      status: response.status,
      bodyText,
    };
  }
}

export interface AiClientOptions {
  transport?: AiTransport;
  isOfflineMode?: boolean;
  allowLocalLoopbackWhenOffline?: boolean;
}

export interface AiCallOptions {
  signal?: AbortSignal;
  isOfflineMode?: boolean;
  allowLocalLoopbackWhenOffline?: boolean;
}

export interface AiProtocolResponse {
  text: string;
  raw: unknown;
  model: string;
  provider: AiProviderId;
  usage?: AiTokenUsage;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  provider: AiProviderId;
  model: string;
  models?: string[];
  message: string;
}

export function buildProviderHttpRequest(
  config: AiProviderConfig,
  apiKey: string,
  req: AiChatRequest
): AiHttpRequest {
  switch (config.provider) {
    case 'gemini':
      return buildGeminiRequest(config, apiKey, req);
    case 'openai_compatible':
      return buildOpenAiCompatibleRequest(config, apiKey, req);
    case 'anthropic':
      return buildAnthropicRequest(config, apiKey, req);
    case 'ollama':
      return buildOllamaChatRequest(config, req);
    default: {
      const exhaustive: never = config.provider;
      throw new Error(`Unsupported AI provider: ${String(exhaustive)}`);
    }
  }
}

export function parseProviderHttpResponse(
  provider: AiProviderId,
  status: number,
  bodyText: string
): { text: string; raw: unknown; usage?: AiTokenUsage } {
  switch (provider) {
    case 'gemini':
      return parseGeminiResponse(status, bodyText);
    case 'openai_compatible':
      return parseOpenAiCompatibleResponse(status, bodyText);
    case 'anthropic':
      return parseAnthropicResponse(status, bodyText);
    case 'ollama':
      return parseOllamaChatResponse(status, bodyText);
    default: {
      const exhaustive: never = provider;
      throw new Error(`Unsupported AI provider: ${String(exhaustive)}`);
    }
  }
}

export class AiClient {
  private readonly transport: AiTransport;
  private isOfflineMode: boolean;
  private allowLocalLoopbackWhenOffline: boolean;
  private usageSummary: AiSessionUsageSummary = {
    requestCount: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    reasoningTokens: 0,
  };

  constructor(options: AiClientOptions = {}) {
    this.transport = options.transport ?? new FetchAiTransport();
    this.isOfflineMode = options.isOfflineMode ?? false;
    this.allowLocalLoopbackWhenOffline = options.allowLocalLoopbackWhenOffline ?? true;
  }

  getUsageSummary(): AiSessionUsageSummary {
    return { ...this.usageSummary };
  }

  resetUsageSummary(): void {
    this.usageSummary = {
      requestCount: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cacheHitTokens: 0,
      reasoningTokens: 0,
    };
  }

  private recordUsage(model: string, usage?: AiTokenUsage): void {
    this.usageSummary.requestCount += 1;
    this.usageSummary.lastModel = model;
    this.usageSummary.lastUpdatedAt = new Date().toISOString();
    if (!usage) return;
    this.usageSummary.promptTokens += usage.promptTokens;
    this.usageSummary.completionTokens += usage.completionTokens;
    this.usageSummary.totalTokens += usage.totalTokens;
    this.usageSummary.cacheHitTokens += usage.cacheHitTokens ?? 0;
    this.usageSummary.reasoningTokens += usage.reasoningTokens ?? 0;
  }

  setOfflineMode(isOfflineMode: boolean, allowLocalLoopbackWhenOffline?: boolean): void {
    this.isOfflineMode = isOfflineMode;
    if (allowLocalLoopbackWhenOffline !== undefined) {
      this.allowLocalLoopbackWhenOffline = allowLocalLoopbackWhenOffline;
    }
  }

  getOfflineSettings(): { isOfflineMode: boolean; allowLocalLoopbackWhenOffline: boolean } {
    return {
      isOfflineMode: this.isOfflineMode,
      allowLocalLoopbackWhenOffline: this.allowLocalLoopbackWhenOffline,
    };
  }

  private assertRequestAllowed(
    provider: AiProviderId,
    url: string,
    options?: AiCallOptions
  ): void {
    const offline = options?.isOfflineMode ?? this.isOfflineMode;
    if (!offline) return;

    const allowLoopback =
      options?.allowLocalLoopbackWhenOffline ?? this.allowLocalLoopbackWhenOffline;

    if (!allowLoopback) {
      throw new OfflineModeBlockedError(
        provider,
        url,
        `当前处于严格离线模式（已禁用所有 AI 请求），已拦截向 ${provider} (${url}) 的请求。`
      );
    }

    if (!isLocalLoopbackUrl(url)) {
      throw new OfflineModeBlockedError(provider, url);
    }
  }

  async chat(
    config: AiProviderConfig,
    apiKey: string,
    req: AiChatRequest,
    options?: AiCallOptions
  ): Promise<AiProtocolResponse> {
    const httpReq = buildProviderHttpRequest(config, apiKey, req);
    this.assertRequestAllowed(config.provider, httpReq.url, options);

    try {
      const res = await this.transport.request(httpReq, options?.signal);
      const parsed = parseProviderHttpResponse(config.provider, res.status, res.bodyText);
      this.recordUsage(config.model, parsed.usage);
      return {
        text: parsed.text,
        raw: parsed.raw,
        model: config.model,
        provider: config.provider,
        ...(parsed.usage ? { usage: parsed.usage } : {}),
      };
    } catch (err) {
      if (err instanceof OfflineModeBlockedError) {
        throw err;
      }
      if ((err instanceof Error && err.name === 'AbortError') || options?.signal?.aborted) {
        throw err;
      }
      const status = err instanceof ProtocolHttpError ? err.status : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err);
      const cleanMessage = sanitizeErrorMessage(rawMessage, [apiKey]);
      throw new AiRequestError(config.provider, cleanMessage, status);
    }
  }

  async listOllamaModels(
    baseUrl: string = DEFAULT_OLLAMA_BASE_URL,
    options?: AiCallOptions
  ): Promise<string[]> {
    const httpReq = buildOllamaTagsRequest(baseUrl);
    this.assertRequestAllowed('ollama', httpReq.url, options);

    try {
      const res = await this.transport.request(httpReq, options?.signal);
      const parsed = parseOllamaTagsResponse(res.status, res.bodyText);
      return parsed.models;
    } catch (err) {
      if (err instanceof OfflineModeBlockedError) {
        throw err;
      }
      if ((err instanceof Error && err.name === 'AbortError') || options?.signal?.aborted) {
        throw err;
      }
      const status = err instanceof ProtocolHttpError ? err.status : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new AiRequestError('ollama', sanitizeErrorMessage(rawMessage), status);
    }
  }

  async listAvailableModels(
    config: AiProviderConfig,
    apiKey: string,
    options?: AiCallOptions
  ): Promise<string[]> {
    if (config.provider === 'ollama') {
      return this.listOllamaModels(config.baseUrl || DEFAULT_OLLAMA_BASE_URL, options);
    }

    const base = (config.baseUrl || '').trim().replace(/\/+$/, '');
    let url = '';
    const headers: Record<string, string> = { Accept: 'application/json' };

    if (config.provider === 'openai_compatible') {
      if (!base) {
        throw new Error('请先填写 OpenAI 兼容接口的 Base URL。');
      }
      const normalizedRoot = base.replace(/\/chat\/completions$/i, '');
      url = normalizedRoot.endsWith('/models') ? normalizedRoot : `${normalizedRoot}/models`;
      if (apiKey.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
      }
    } else if (config.provider === 'gemini') {
      const root = (base || 'https://generativelanguage.googleapis.com').replace(/\/v1beta$/i, '');
      const trimmedKey = apiKey.trim();
      if (!trimmedKey) {
        throw new Error('拉取 Google Gemini 可用模型需要先填写 API Key。');
      }
      url = `${root}/v1beta/models`;
      headers['x-goog-api-key'] = trimmedKey;
    } else if (config.provider === 'anthropic') {
      const root = (base || 'https://api.anthropic.com').replace(/\/v1(?:\/messages)?$/i, '');
      const trimmedKey = apiKey.trim();
      if (!trimmedKey) {
        throw new Error('拉取 Anthropic 可用模型需要先填写 API Key。');
      }
      url = `${root}/v1/models`;
      headers['x-api-key'] = trimmedKey;
      headers['anthropic-version'] = '2023-06-01';
    }

    this.assertRequestAllowed(config.provider, url, options);

    try {
      const res = await this.transport.request(
        {
          url,
          method: 'GET',
          headers,
        },
        options?.signal
      );

      if (res.status < 200 || res.status >= 300) {
        throw new ProtocolHttpError(res.status, `HTTP ${res.status}: ${res.bodyText.slice(0, 240)}`);
      }

      const parsed = JSON.parse(res.bodyText) as Record<string, unknown>;
      const ids: string[] = [];

      if (config.provider === 'gemini' && Array.isArray(parsed.models)) {
        for (const item of parsed.models) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const methods = Array.isArray(obj.supportedGenerationMethods)
            ? (obj.supportedGenerationMethods as unknown[])
            : [];
          if (methods.length > 0 && !methods.includes('generateContent')) continue;
          const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
          if (rawName) {
            ids.push(rawName.replace(/^models\//, ''));
          }
        }
      } else if (Array.isArray(parsed.data)) {
        for (const item of parsed.data) {
          if (!item || typeof item !== 'object') continue;
          const id = (item as Record<string, unknown>).id;
          if (typeof id === 'string' && id.trim()) {
            ids.push(id.trim());
          }
        }
      }

      return Array.from(new Set(ids)).sort((a, b) => a.localeCompare(b));
    } catch (err) {
      if (err instanceof OfflineModeBlockedError) {
        throw err;
      }
      if ((err instanceof Error && err.name === 'AbortError') || options?.signal?.aborted) {
        throw err;
      }
      const status = err instanceof ProtocolHttpError ? err.status : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new AiRequestError(config.provider, sanitizeErrorMessage(rawMessage, [apiKey]), status);
    }
  }

  async testConnection(
    config: AiProviderConfig,
    apiKey: string,
    options?: AiCallOptions
  ): Promise<ConnectionTestResult> {
    const startedAt = Date.now();
    if (config.provider === 'ollama') {
      const models = await this.listOllamaModels(config.baseUrl || DEFAULT_OLLAMA_BASE_URL, options);
      const latencyMs = Date.now() - startedAt;
      const targetModel = config.model.trim();
      const matched =
        !targetModel ||
        models.some((m) => m === targetModel || m.startsWith(`${targetModel}:`));
      if (!matched) {
        return {
          ok: false,
          latencyMs,
          provider: 'ollama',
          model: config.model,
          models,
          message: `已连接本地 Ollama，但未找到模型 "${targetModel}"。可用模型：${models.join(', ') || '无'}`,
        };
      }
      return {
        ok: true,
        latencyMs,
        provider: 'ollama',
        model: config.model,
        models,
        message: `Ollama 连接成功，检测到 ${models.length} 个本地模型`,
      };
    }

    const res = await this.chat(
      config,
      apiKey,
      {
        systemPrompt: 'You are a concise connectivity probe. Reply with OK.',
        userPrompt: 'OK',
        temperature: 0,
        maxTokens: 64,
      },
      options
    );
    const latencyMs = Date.now() - startedAt;
    return {
      ok: true,
      latencyMs,
      provider: config.provider,
      model: res.model,
      message: `${config.label || config.provider} 连通性校验通过（${latencyMs} ms）`,
    };
  }
}
