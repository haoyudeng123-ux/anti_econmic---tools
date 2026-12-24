import { describe, expect, it, vi } from 'vitest';
import {
  AiClient,
  AiEconomicsTranslatorPlugin,
  AiResponseCache,
  assessPdfPageTextQuality,
  extractStructuredPdfPage,
  generateSinglePaperFeedback,
  parseOpenAiCompatibleResponse,
  segmentPdfPagesToParagraphs,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
  type PdfTextItem,
  type StructuredParagraph,
} from '../src/index.js';

const MOCK_PROVIDER: AiProviderConfig = {
  id: 'p_ds',
  provider: 'openai_compatible',
  label: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
};

describe('Phase 1: PDF Garble/Layout Guards & DeepSeek Cost Optimization', () => {
  it('classifies broken ToUnicode CMap text as garbled, short slides as sparse_transition, and clean econ text as clean', () => {
    const garbledCover = 'Ǻ‚ĴAȃû\nOligopoly and Game !eory';
    const garbledBody =
      '• 1ƗÁ9ȇbest responseȈȊ M|9cƺŸ hTȉc 1ƗhT\n• ǔĥƿƢȇdominant s"a#gyȈȊ\n• çćǪź (price compe$$on)';
    const cleanTransition = '博弈论简介';
    const cleanChinese =
      '在完全竞争市场中，每个企业对市场价格的影响可以忽略不计；在古诺双寡头模型下，均衡产量为 q1 = q2 = 8/3，市场价格 P = 14/3。';
    const cleanEnglish =
      'We study how Bertrand price competition and Cournot quantity competition yield distinct Nash equilibria (p1 >= p2 > 5) with Pareto efficiency implications.';

    expect(assessPdfPageTextQuality(garbledCover).quality).toBe('garbled');
    expect(assessPdfPageTextQuality(garbledBody).quality).toBe('garbled');
    expect(assessPdfPageTextQuality(cleanTransition).quality).toBe('sparse_transition');
    expect(assessPdfPageTextQuality('').quality).toBe('scan_image');
    expect(assessPdfPageTextQuality(cleanChinese).quality).toBe('clean');
    expect(assessPdfPageTextQuality(cleanEnglish).quality).toBe('clean');
  });

  it('prevents landscape presentation slides from false two-column splitting and stops cross-blank-page glue', () => {
    // 16:9 landscape slide (960x540): left bullet list + right 2x2 payoff matrix
    const slideItems: PdfTextItem[] = [
      { str: '囚徒困境', x: 420, y: 480, width: 120, height: 24 },
      { str: '给定甲检举，最优应对是检举', x: 60, y: 360, width: 280, height: 14 },
      { str: '给定甲沉默，最优应对还是检举', x: 60, y: 300, width: 290, height: 14 },
      { str: '检举', x: 560, y: 360, width: 40, height: 14 },
      { str: '5, 5', x: 680, y: 360, width: 40, height: 14 },
      { str: '沉默', x: 560, y: 300, width: 40, height: 14 },
      { str: '10, 0', x: 680, y: 300, width: 45, height: 14 },
    ];
    const layout = extractStructuredPdfPage({
      pageNumber: 13,
      pageWidth: 960,
      pageHeight: 540,
      items: slideItems,
    });
    expect(layout.isTwoColumn).toBe(false);

    // Cross-page segmentation across a short transition divider page must NOT glue paragraphs
    const segmented = segmentPdfPagesToParagraphs([
      {
        pageNumber: 8,
        bodyLines: [
          {
            text: 'In duopoly, firms face strategic incentives without period ending',
            x: 72,
            endX: 480,
            y: 120,
            width: 408,
            height: 12,
            items: [],
          },
        ],
      },
      {
        pageNumber: 9,
        textQuality: 'sparse_transition',
        bodyLines: [
          {
            text: '博弈论简介',
            x: 360,
            endX: 460,
            y: 270,
            width: 100,
            height: 22,
            items: [],
          },
        ],
      },
      {
        pageNumber: 10,
        bodyLines: [
          {
            text: 'next chapter begins cleanly here.',
            x: 72,
            endX: 320,
            y: 420,
            width: 248,
            height: 12,
            items: [],
          },
        ],
      },
    ]);
    expect(segmented.paragraphs).toHaveLength(3);
    expect(segmented.paragraphs[0]!.pageEnd).toBe(8);
    expect(segmented.paragraphs[2]!.pageStart).toBe(10);
  });

  it('parses OpenAI/DeepSeek token usage & cache hits, tracks AiClient session usage, and reports reasoning_content exhaustion clearly', async () => {
    const parsed = parseOpenAiCompatibleResponse(
      200,
      JSON.stringify({
        choices: [{ message: { content: 'OK' } }],
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 150,
          total_tokens: 1350,
          prompt_cache_hit_tokens: 900,
          completion_tokens_details: { reasoning_tokens: 40 },
        },
      })
    );
    expect(parsed.usage).toEqual({
      promptTokens: 1200,
      completionTokens: 150,
      totalTokens: 1350,
      cacheHitTokens: 900,
      reasoningTokens: 40,
    });

    // Reasoning-only exhaustion throws helpful message
    expect(() =>
      parseOpenAiCompatibleResponse(
        200,
        JSON.stringify({
          choices: [{ message: { content: '', reasoning_content: 'Let me think step by step...' } }],
        })
      )
    ).toThrow(/deepseek-chat|max_tokens/);

    const transport: AiTransport = {
      request: vi.fn(async () => ({
        status: 200,
        bodyText: JSON.stringify({
          choices: [{ message: { content: 'OK' } }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            total_tokens: 120,
            prompt_cache_hit_tokens: 80,
          },
        }),
      })),
    };
    const client = new AiClient({ transport });
    await client.testConnection(MOCK_PROVIDER, 'sk-test');
    expect(client.getUsageSummary()).toMatchObject({
      requestCount: 1,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheHitTokens: 80,
    });
  });

  it('blocks garbled text before sending any AI requests and packs consecutive range paragraphs when batchMaxChars is set', async () => {
    const requestFn = vi.fn(async (req: AiHttpRequest): Promise<AiHttpResponse> => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const usr = body.messages[1]!.content;
      if (usr.includes('[P1]') && usr.includes('[P2]') && usr.includes('[P3]')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: '[P1]\n第一段译文。\n\n[P2]\n第二段译文。\n\n[P3]\n第三段译文。',
                },
              },
            ],
            usage: { prompt_tokens: 300, completion_tokens: 60, total_tokens: 360 },
          }),
        };
      }
      throw new Error(`Unexpected prompt: ${usr}`);
    });

    const client = new AiClient({ transport: { request: requestFn } });
    const cache = new AiResponseCache();
    const plugin = new AiEconomicsTranslatorPlugin(
      client,
      async () => ({ providerConfig: MOCK_PROVIDER, apiKey: 'sk-test' }),
      { cache }
    );

    const paperMeta = {
      paper_id: 'p_garble',
      title: 'Oligopoly and Game Theory',
      chinese_title: '寡头及博弈论',
      author: 'Course Slides',
      year: 2026,
      journal: '',
      tags: ['博弈论'],
    };

    const garbledText =
      'Ǻ‚ĴAȃû ȀǦƇŭ ŝǈŷŉ ǒLƦǨ fǪź ƿƢƘT s"a#gy compe$$on Ba*le of +e Sexes';

    await expect(
      generateSinglePaperFeedback(client, MOCK_PROVIDER, 'sk-test', {
        paper: paperMeta,
        fullText: garbledText,
      })
    ).rejects.toThrow(/乱码/);

    await expect(
      plugin.translateSinglePage(paperMeta, 1, garbledText)
    ).rejects.toThrow(/乱码/);

    await expect(
      plugin.translateFullDocument(paperMeta, garbledText)
    ).rejects.toThrow(/乱码/);

    // ZERO API calls made for garbled text!
    expect(requestFn).toHaveBeenCalledTimes(0);

    // Batch range translation packs 3 short clean paragraphs into 1 HTTP request
    const cleanParagraphs: StructuredParagraph[] = [
      { index: 1, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'First clean economics paragraph.' },
      { index: 2, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'Second clean economics paragraph.' },
      { index: 3, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'Third clean economics paragraph.' },
    ];
    const batched = await plugin.translateDocumentRange(paperMeta, cleanParagraphs, {
      startParagraph: 1,
      endParagraph: 3,
      targetLang: 'zh-CN',
      style: 'academic',
      batchMaxChars: 1800,
    });

    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(batched.full_translated_text).toBe('第一段译文。\n\n第二段译文。\n\n第三段译文。');

    // Repeating paragraph 2 hits individual cache with 0 extra network calls
    await plugin.translateDocumentRange(paperMeta, cleanParagraphs, {
      startParagraph: 2,
      endParagraph: 2,
      targetLang: 'zh-CN',
      style: 'academic',
      existingCache: batched,
    });
    expect(requestFn).toHaveBeenCalledTimes(1);
  });
});
