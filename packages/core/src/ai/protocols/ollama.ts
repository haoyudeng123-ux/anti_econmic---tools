import type { AiHttpRequest, AiProviderConfig } from '../../types/index.js';
import {
  normalizeBaseUrl,
  parseJsonBodyOrThrow,
  type AiChatRequest,
  type ParsedProtocolResult,
} from './common.js';

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

export function buildOllamaChatRequest(
  config: AiProviderConfig,
  req: AiChatRequest
): AiHttpRequest {
  const base = normalizeBaseUrl(config.baseUrl || DEFAULT_OLLAMA_BASE_URL);
  const url = base.endsWith('/api/chat') ? base : `${base}/api/chat`;

  const temperature = req.temperature ?? config.temperature;
  const maxTokens = req.maxTokens ?? config.maxTokens;
  const options: Record<string, number> = {};
  if (typeof temperature === 'number') {
    options.temperature = temperature;
  }
  if (typeof maxTokens === 'number') {
    options.num_predict = maxTokens;
  }

  const userMessage: Record<string, unknown> = {
    role: 'user',
    content: req.userPrompt,
  };
  if (req.images && req.images.length > 0) {
    userMessage.images = req.images.map((img) => img.base64);
  }

  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    stream: false,
    messages: [{ role: 'system', content: req.systemPrompt }, userMessage],
  };

  if (Object.keys(options).length > 0) {
    payload.options = options;
  }

  return {
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  };
}

export function parseOllamaChatResponse(status: number, bodyText: string): ParsedProtocolResult {
  const raw = parseJsonBodyOrThrow(status, bodyText, 'Ollama') as {
    message?: { content?: unknown };
  };

  const content = raw?.message?.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('Ollama response missing message.content');
  }

  return { text: content.trim(), raw };
}

export function buildOllamaTagsRequest(baseUrl?: string): AiHttpRequest {
  const base = normalizeBaseUrl(baseUrl || DEFAULT_OLLAMA_BASE_URL).replace(/\/api\/chat$/i, '');
  const url = base.endsWith('/api/tags') ? base : `${base}/api/tags`;
  return {
    url,
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
  };
}

export function parseOllamaTagsResponse(
  status: number,
  bodyText: string
): { models: string[]; raw: unknown } {
  const raw = parseJsonBodyOrThrow(status, bodyText, 'Ollama') as {
    models?: Array<{ name?: unknown; model?: unknown }>;
  };

  if (!Array.isArray(raw?.models)) {
    throw new Error('Ollama /api/tags response missing models array');
  }

  const models = raw.models
    .map((m) => (typeof m?.name === 'string' ? m.name : typeof m?.model === 'string' ? m.model : ''))
    .filter((name) => name.length > 0);

  return { models, raw };
}
