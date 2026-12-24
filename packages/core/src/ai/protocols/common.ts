import type { AiImageAttachment, AiTokenUsage } from '../../types/index.js';

export interface AiChatRequest {
  systemPrompt: string;
  userPrompt: string;
  images?: AiImageAttachment[];
  temperature?: number;
  maxTokens?: number;
}

export interface ParsedProtocolResult {
  text: string;
  raw: unknown;
  usage?: AiTokenUsage;
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export function extractErrorMessageFromBody(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return 'Empty response body';
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      if (typeof errObj.message === 'string') return errObj.message;
    }
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Non-JSON error body; fall back to clipped raw text.
  }
  return trimmed.slice(0, 300);
}

export class ProtocolHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ProtocolHttpError';
    this.status = status;
  }
}

export function parseJsonBodyOrThrow(status: number, bodyText: string, providerLabel: string): unknown {
  if (status < 200 || status >= 300) {
    const detail = extractErrorMessageFromBody(bodyText);
    throw new ProtocolHttpError(status, `${providerLabel} HTTP ${status}: ${detail}`);
  }
  try {
    return JSON.parse(bodyText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${providerLabel} returned invalid JSON: ${msg}`);
  }
}
