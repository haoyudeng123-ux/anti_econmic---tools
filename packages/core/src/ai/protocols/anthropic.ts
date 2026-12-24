import type { AiHttpRequest, AiProviderConfig } from '../../types/index.js';
import {
  normalizeBaseUrl,
  parseJsonBodyOrThrow,
  type AiChatRequest,
  type ParsedProtocolResult,
} from './common.js';

export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_API_VERSION = '2023-06-01';

export function buildAnthropicRequest(
  config: AiProviderConfig,
  apiKey: string,
  req: AiChatRequest
): AiHttpRequest {
  const base = normalizeBaseUrl(config.baseUrl || DEFAULT_ANTHROPIC_BASE_URL);
  let url: string;
  if (base.endsWith('/v1/messages')) {
    url = base;
  } else if (base.endsWith('/v1')) {
    url = `${base}/messages`;
  } else {
    url = `${base}/v1/messages`;
  }

  const temperature = req.temperature ?? config.temperature;
  const maxTokens = req.maxTokens ?? config.maxTokens ?? 4096;

  const userContent =
    req.images && req.images.length > 0
      ? [
          ...req.images.map((img) => ({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.base64,
            },
          })),
          { type: 'text', text: req.userPrompt },
        ]
      : req.userPrompt;

  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    max_tokens: maxTokens,
    system: req.systemPrompt,
    messages: [{ role: 'user', content: userContent }],
  };

  if (typeof temperature === 'number') {
    payload.temperature = temperature;
  }

  return {
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey.trim(),
      'anthropic-version': ANTHROPIC_API_VERSION,
    },
    body: JSON.stringify(payload),
  };
}

export function parseAnthropicResponse(status: number, bodyText: string): ParsedProtocolResult {
  const raw = parseJsonBodyOrThrow(status, bodyText, 'Anthropic') as {
    content?: Array<{ type?: unknown; text?: unknown }>;
  };

  if (!Array.isArray(raw?.content)) {
    throw new Error('Anthropic response missing content array');
  }

  const text = raw.content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('')
    .trim();

  if (!text) {
    throw new Error('Anthropic response contained no text blocks');
  }

  return { text, raw };
}
