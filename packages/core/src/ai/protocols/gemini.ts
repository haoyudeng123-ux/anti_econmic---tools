import type { AiHttpRequest, AiProviderConfig } from '../../types/index.js';
import {
  normalizeBaseUrl,
  parseJsonBodyOrThrow,
  type AiChatRequest,
  type ParsedProtocolResult,
} from './common.js';

export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';

export function buildGeminiRequest(
  config: AiProviderConfig,
  apiKey: string,
  req: AiChatRequest
): AiHttpRequest {
  const base = normalizeBaseUrl(config.baseUrl || DEFAULT_GEMINI_BASE_URL);
  const modelId = encodeURIComponent(config.model.trim());
  const url = base.endsWith('/v1beta')
    ? `${base}/models/${modelId}:generateContent`
    : `${base}/v1beta/models/${modelId}:generateContent`;

  const temperature = req.temperature ?? config.temperature;
  const maxOutputTokens = req.maxTokens ?? config.maxTokens;

  const generationConfig: Record<string, number> = {};
  if (typeof temperature === 'number') {
    generationConfig.temperature = temperature;
  }
  if (typeof maxOutputTokens === 'number') {
    generationConfig.maxOutputTokens = maxOutputTokens;
  }

  const userParts: Array<Record<string, unknown>> = [{ text: req.userPrompt }];
  if (req.images && req.images.length > 0) {
    for (const img of req.images) {
      userParts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      });
    }
  }

  const payload: Record<string, unknown> = {
    systemInstruction: {
      parts: [{ text: req.systemPrompt }],
    },
    contents: [
      {
        role: 'user',
        parts: userParts,
      },
    ],
  };

  if (Object.keys(generationConfig).length > 0) {
    payload.generationConfig = generationConfig;
  }

  return {
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey.trim(),
    },
    body: JSON.stringify(payload),
  };
}

export function parseGeminiResponse(status: number, bodyText: string): ParsedProtocolResult {
  const raw = parseJsonBodyOrThrow(status, bodyText, 'Gemini') as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: unknown; thought?: unknown }>;
      };
    }>;
  };

  const parts = raw?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    throw new Error('Gemini response missing candidates[0].content.parts');
  }

  const nonThoughtParts = parts.filter((p) => p?.thought !== true);
  const effectiveParts = nonThoughtParts.length > 0 ? nonThoughtParts : parts;
  const text = effectiveParts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw new Error('Gemini response contained no text parts');
  }

  return { text, raw };
}
