import type { AiHttpRequest, AiProviderConfig } from '../../types/index.js';
import {
  normalizeBaseUrl,
  parseJsonBodyOrThrow,
  type AiChatRequest,
  type ParsedProtocolResult,
} from './common.js';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

export function buildOpenAiCompatibleRequest(
  config: AiProviderConfig,
  apiKey: string,
  req: AiChatRequest
): AiHttpRequest {
  const base = normalizeBaseUrl(config.baseUrl || DEFAULT_OPENAI_BASE_URL);
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const trimmedKey = apiKey.trim();
  if (trimmedKey.length > 0) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }

  const temperature = req.temperature ?? config.temperature;
  const maxTokens = req.maxTokens ?? config.maxTokens;

  const userContent =
    req.images && req.images.length > 0
      ? [
          { type: 'text', text: req.userPrompt },
          ...req.images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
          })),
        ]
      : req.userPrompt;

  const payload: Record<string, unknown> = {
    model: config.model.trim(),
    messages: [
      { role: 'system', content: req.systemPrompt },
      { role: 'user', content: userContent },
    ],
  };

  if (typeof temperature === 'number') {
    payload.temperature = temperature;
  }
  if (typeof maxTokens === 'number') {
    payload.max_tokens = maxTokens;
  }

  return {
    url,
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  };
}

export function parseOpenAiCompatibleResponse(
  status: number,
  bodyText: string
): ParsedProtocolResult {
  const raw = parseJsonBodyOrThrow(status, bodyText, 'OpenAI-Compatible') as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: unknown;
        reasoning_content?: unknown;
      };
    }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      prompt_cache_hit_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };

  const firstChoice = raw?.choices?.[0];
  const content = firstChoice?.message?.content;
  const reasoningContent = firstChoice?.message?.reasoning_content;
  let text = '';
  if (typeof content === 'string') {
    text = content.trim();
  } else if (Array.isArray(content)) {
    text = content
      .map((item) => {
        if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
          return (item as { text: string }).text;
        }
        return '';
      })
      .join('')
      .trim();
  }

  const rawUsage = raw?.usage;
  const usage =
    rawUsage &&
    (typeof rawUsage.prompt_tokens === 'number' ||
      typeof rawUsage.completion_tokens === 'number' ||
      typeof rawUsage.total_tokens === 'number')
      ? {
          promptTokens: Number(rawUsage.prompt_tokens ?? 0) || 0,
          completionTokens: Number(rawUsage.completion_tokens ?? 0) || 0,
          totalTokens:
            Number(rawUsage.total_tokens ?? 0) ||
            (Number(rawUsage.prompt_tokens ?? 0) || 0) +
              (Number(rawUsage.completion_tokens ?? 0) || 0),
          ...(typeof rawUsage.prompt_cache_hit_tokens === 'number'
            ? { cacheHitTokens: rawUsage.prompt_cache_hit_tokens }
            : typeof rawUsage.prompt_tokens_details?.cached_tokens === 'number'
              ? { cacheHitTokens: rawUsage.prompt_tokens_details.cached_tokens }
              : {}),
          ...(typeof rawUsage.completion_tokens_details?.reasoning_tokens === 'number'
            ? { reasoningTokens: rawUsage.completion_tokens_details.reasoning_tokens }
            : {}),
        }
      : undefined;

  if (!text) {
    if (typeof reasoningContent === 'string' && reasoningContent.trim().length > 0) {
      throw new Error(
        'OpenAI-Compatible 推理模型在 max_tokens 限制内仅输出了思考过程（reasoning_content），未生成最终正文。建议调大 max_tokens 或切换为高性价比对话模型（如 deepseek-chat）。'
      );
    }
    throw new Error('OpenAI-Compatible response missing choices[0].message.content');
  }

  return { text, raw, ...(usage ? { usage } : {}) };
}
