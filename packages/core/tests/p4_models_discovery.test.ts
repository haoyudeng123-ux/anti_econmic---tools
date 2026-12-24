import { describe, expect, it } from 'vitest';
import {
  AiClient,
  OfflineModeBlockedError,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiTransport,
} from '../src/index.js';

describe('Multi-protocol live model discovery (AiClient.listAvailableModels)', () => {
  it('fetches OpenAI-compatible models (e.g. DeepSeek /v1/models)', async () => {
    let captured: AiHttpRequest | null = null;
    const transport: AiTransport = {
      async request(req): Promise<AiHttpResponse> {
        captured = req;
        return {
          status: 200,
          bodyText: JSON.stringify({
            data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }],
          }),
        };
      },
    };
    const client = new AiClient({ transport });
    const models = await client.listAvailableModels(
      {
        id: 'ds',
        provider: 'openai_compatible',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-flash',
      },
      'sk-secret'
    );
    expect(captured?.url).toBe('https://api.deepseek.com/v1/models');
    expect(captured?.headers.Authorization).toBe('Bearer sk-secret');
    expect(models).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
  });

  it('fetches Gemini models and strips models/ prefix while filtering generateContent', async () => {
    const transport: AiTransport = {
      async request(): Promise<AiHttpResponse> {
        return {
          status: 200,
          bodyText: JSON.stringify({
            models: [
              { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
              { name: 'models/gemini-4-argon', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
        };
      },
    };
    const client = new AiClient({ transport });
    const models = await client.listAvailableModels(
      {
        id: 'gem',
        provider: 'gemini',
        label: 'Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-3.8-flash',
      },
      'AIza-secret'
    );
    expect(models).toEqual(['gemini-3.8-flash', 'gemini-4-argon']);
  });

  it('blocks external model discovery when offline_mode is enabled', async () => {
    const client = new AiClient({
      isOfflineMode: true,
      transport: {
        async request(): Promise<AiHttpResponse> {
          throw new Error('should not execute network call');
        },
      },
    });
    await expect(
      client.listAvailableModels(
        {
          id: 'ds',
          provider: 'openai_compatible',
          label: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-flash',
        },
        'sk-secret'
      )
    ).rejects.toBeInstanceOf(OfflineModeBlockedError);
  });
});
