import { describe, expect, it, vi } from 'vitest';
import {
  AiClient,
  AiDocumentVisionPlugin,
  buildAnthropicRequest,
  buildGeminiRequest,
  buildOllamaChatRequest,
  buildOpenAiCompatibleRequest,
  computePerceptualHashSimilarity,
  inferVisionDetectedElements,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
} from '../src/index.js';

describe('Phase 3: Multimodal 4-Protocol Payloads & AiDocumentVisionPlugin', () => {
  it('encodes image attachments cleanly across OpenAI, Gemini, Anthropic, and Ollama protocols', () => {
    const req = {
      systemPrompt: 'Vision expert',
      userPrompt: 'Parse payoff matrix',
      images: [{ mimeType: 'image/jpeg' as const, base64: 'QUJDRA==' }],
    };

    const openaiReq = buildOpenAiCompatibleRequest(
      { id: 'p1', provider: 'openai_compatible', label: 'OAI', baseUrl: 'https://api.test/v1', model: 'gpt-4o-mini' },
      'sk-1',
      req
    );
    const openaiBody = JSON.parse(openaiReq.body!) as { messages: Array<{ content: unknown }> };
    expect(Array.isArray(openaiBody.messages[1]!.content)).toBe(true);
    expect(JSON.stringify(openaiBody.messages[1]!.content)).toContain('data:image/jpeg;base64,QUJDRA==');

    const geminiReq = buildGeminiRequest(
      { id: 'p2', provider: 'gemini', label: 'Gem', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
      'AIza-1',
      req
    );
    const geminiBody = JSON.parse(geminiReq.body!) as { contents: Array<{ parts: unknown[] }> };
    expect(geminiBody.contents[0]!.parts).toHaveLength(2);
    expect(JSON.stringify(geminiBody.contents[0]!.parts[1])).toContain('inlineData');

    const anthropicReq = buildAnthropicRequest(
      { id: 'p3', provider: 'anthropic', label: 'Ant', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-sonnet' },
      'sk-ant-1',
      req
    );
    const anthropicBody = JSON.parse(anthropicReq.body!) as { messages: Array<{ content: unknown[] }> };
    expect(anthropicBody.messages[0]!.content).toHaveLength(2);
    expect(JSON.stringify(anthropicBody.messages[0]!.content[0])).toContain('"type":"image"');

    const ollamaReq = buildOllamaChatRequest(
      { id: 'p4', provider: 'ollama', label: 'Oll', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5vl' },
      req
    );
    const ollamaBody = JSON.parse(ollamaReq.body!) as { messages: Array<{ images?: string[] }> };
    expect(ollamaBody.messages[1]!.images).toEqual(['QUJDRA==']);
  });

  it('caches parsed pages, detects economics elements, reuses >=96% progressive slides with 0 API calls, and sends diff hint for 85%-96% slides', async () => {
    expect(computePerceptualHashSimilarity('ffffffffffffffff', 'ffffffffffffffff')).toBe(1);
    expect(computePerceptualHashSimilarity('ffffffffffffffff', 'fffffffffffffffe')).toBeGreaterThan(0.96);
    expect(computePerceptualHashSimilarity('ffffffffffffffff', 'ffffffffffffff00')).toBe(0.875);

    const requestFn = vi.fn(async (_req: AiHttpRequest): Promise<AiHttpResponse> => ({
      status: 200,
      bodyText: JSON.stringify({
        choices: [
          {
            message: {
              content: [
                '| 甲\\乙 | 检举 | 沉默 |',
                '| :--- | :--- | :--- |',
                '| 检举 | 5 [蓝圈], 5 [红圈] 【双圈: 纳什均衡】 | 0 [蓝圈], 10 |',
                '| 沉默 | 10, 0 [红圈] | 1, 1 【彩色高亮: 帕累托有效】 |',
                '',
                '古诺均衡公式：$$q_1 = q_2 = \\frac{8}{3}$$，反应曲线 BR1 与 BR2 交点坐标为 (8/3, 8/3)。',
              ].join('\n'),
            },
          },
        ],
      }),
    }));

    const provider: AiProviderConfig = {
      id: 'p_vis',
      provider: 'openai_compatible',
      label: 'Vision VL',
      baseUrl: 'https://api.vision.test/v1',
      model: 'qwen-vl-max',
    };
    const client = new AiClient({ transport: { request: requestFn } });
    const plugin = new AiDocumentVisionPlugin(client, async () => ({
      providerConfig: provider,
      apiKey: 'sk-vis',
    }));

    const paper = {
      paper_id: 'p_slides',
      title: 'Oligopoly and Game Theory',
      chinese_title: '寡头及博弈论',
      author: 'Slides',
      year: 2026,
    };

    // 1. Parse page 15 -> 1 API call
    const r1 = await plugin.parsePageImage(paper, {
      pageNumber: 15,
      mode: 'full_page',
      imageBase64: 'QUJD',
      mimeType: 'image/jpeg',
      imageHash: 'ffffffffffffffff',
    });
    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(r1.entry.detectedElements).toEqual(
      expect.arrayContaining(['table', 'game_matrix', 'chart', 'formula'])
    );
    expect(inferVisionDetectedElements(r1.entry.markdown)).toContain('game_matrix');

    // 2. Exact repeat on page 15 -> cache hit, 0 extra calls
    await plugin.parsePageImage(paper, {
      pageNumber: 15,
      mode: 'full_page',
      imageBase64: 'QUJD',
      mimeType: 'image/jpeg',
      imageHash: 'ffffffffffffffff',
      existingCache: r1.cache,
    });
    expect(requestFn).toHaveBeenCalledTimes(1);

    // 3. Page 16 is 98.4% identical (1-bit diff) -> reused from page 15 with 0 extra calls!
    const r3 = await plugin.parsePageImage(paper, {
      pageNumber: 16,
      mode: 'full_page',
      imageBase64: 'QUJE',
      mimeType: 'image/jpeg',
      imageHash: 'fffffffffffffffe',
      existingCache: r1.cache,
    });
    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(r3.entry.reusedFromPage).toBe(15);

    // 4. Page 17 is 87.5% similar (progressive highlight added) -> sends progressive diff hint
    await plugin.parsePageImage(paper, {
      pageNumber: 17,
      mode: 'full_page',
      imageBase64: 'QUJF',
      mimeType: 'image/jpeg',
      imageHash: 'ffffffffffffff0e',
      existingCache: r3.cache,
    });
    expect(requestFn).toHaveBeenCalledTimes(2);
    const secondPayload = JSON.parse(requestFn.mock.calls[1]![0].body!) as {
      messages: Array<{ content: Array<{ text?: string }> }>;
    };
    expect(secondPayload.messages[1]!.content[0]!.text).toContain('[渐进复用页提示]');
  });
});
