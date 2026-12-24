import { describe, expect, it, vi } from 'vitest';
import {
  AiClient,
  AiEconomicsTranslatorPlugin,
  AiResponseCache,
  buildAiCacheKey,
  BUILTIN_ECONOMICS_GLOSSARY,
  computeGlossaryHash,
  DEFAULT_READER_PREFERENCES,
  ECONOMICS_PRESET_DATA,
  formatGlossaryPromptBlock,
  generateKnowledgeClusters,
  generatePeriodReview,
  generateRollingBatchReport,
  generateSinglePaperFeedback,
  matchRelevantGlossaryEntries,
  mergeGlossaryEntries,
  mergeReaderPreferences,
  resolveProviderForTask,
  resolveVisibleTranslationSegments,
  stripPromptEcho,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
  type AppConfig,
  type PaperFullTranslationCache,
  type RollingBatchPaperInput,
  type StructuredParagraph,
} from '../src/index.js';

const PROVIDER_A: AiProviderConfig = {
  id: 'p_fast',
  provider: 'openai_compatible',
  label: 'Fast Model',
  baseUrl: 'https://api.example.com/v1',
  model: 'fast-mini',
};

const PROVIDER_B: AiProviderConfig = {
  id: 'p_deep',
  provider: 'openai_compatible',
  label: 'Deep Model',
  baseUrl: 'https://api.example.com/v1',
  model: 'deep-reasoner',
};

function makeParagraphs(): StructuredParagraph[] {
  return [
    {
      index: 1,
      pageStart: 1,
      pageEnd: 1,
      blockType: 'heading',
      text: '1 Introduction',
    },
    {
      index: 2,
      pageStart: 1,
      pageEnd: 1,
      blockType: 'body',
      text: 'We study how QSBS tax incentives affect angel investor funding and venture capital supply using DID.',
    },
    {
      index: 3,
      pageStart: 1,
      pageEnd: 1,
      blockType: 'body',
      text: 'Our identification leverages parallel trends across CBSA labor markets with fixed effects.',
    },
    {
      index: 4,
      pageStart: 2,
      pageEnd: 2,
      blockType: 'body',
      text: 'Adverse selection and carried interest rules shape early-stage startups in triple-differences.',
    },
    {
      index: 5,
      pageStart: 2,
      pageEnd: 2,
      blockType: 'body',
      text: 'Placebo tests and robustness checks confirm the main IV estimates.',
    },
  ];
}

function makeBatchPaper(index: number): RollingBatchPaperInput {
  return {
    paper_id: `p_${String(index).padStart(3, '0')}`,
    title: `Study ${index} on DID and IV`,
    author: `Author ${index}`,
    year: 2020 + index,
    tags: ['DID', 'VC'],
    total_minutes: 45,
    notes_user: {
      basic_info: `Basic ${index}`,
      research_question: `RQ ${index}`,
      marginal_contribution: `Contrib ${index}`,
      mechanism_or_identification: `DID ${index}`,
      key_findings: `Findings ${index}`,
      critical_thinking: `Question ${index}?`,
      other_text: '',
    },
  };
}

describe('R3/R4/R5: Task Router, Glossary, Cache, Output Guard & Range Translation', () => {
  it('routes tasks according to priority: override -> task_routes -> selected -> first provider', () => {
    const config: AppConfig = {
      schema_version: '1.0.0',
      language: 'zh-CN',
      offline_mode: false,
      auto_trigger_rolling_report: false,
      selected_ai_config_id: 'p_fast',
      custom_icon_rel_path: null,
      ai_providers: [PROVIDER_A, PROVIDER_B],
      ai_task_routes: {
        single_paper_feedback: 'p_deep',
      },
      data_dir_mode: 'default',
      updated_at: '2026-12-24T00:00:00.000Z',
    };

    expect(resolveProviderForTask(config, 'single_paper_feedback')?.id).toBe('p_deep');
    expect(resolveProviderForTask(config, 'selection_translate')?.id).toBe('p_fast');
    expect(resolveProviderForTask(config, 'single_paper_feedback', 'p_fast')?.id).toBe('p_fast');

    const fallbackConfig: AppConfig = {
      ...config,
      selected_ai_config_id: 'missing_id',
      ai_task_routes: { period_review: 'deleted_id' },
    };
    expect(resolveProviderForTask(fallbackConfig, 'period_review')?.id).toBe('p_fast');
    expect(resolveProviderForTask({ ...config, ai_providers: [] }, 'period_review')).toBeNull();
  });

  it('provides ~50 built-in terms, merges overrides, matches <=12 on word boundaries, and formats compactly', () => {
    expect(BUILTIN_ECONOMICS_GLOSSARY.length).toBeGreaterThanOrEqual(45);

    const merged = mergeGlossaryEntries([
      { term_en: 'QSBS', term_zh: '合格小企业股票（自定义）', domain: 'vc_finance' },
      { term_en: 'unicorn exit', term_zh: '独角兽退出', domain: 'vc_finance' },
    ]);
    const qsbsEntry = merged.find((e) => e.term_en === 'QSBS');
    expect(qsbsEntry?.term_zh).toBe('合格小企业股票（自定义）');

    // Word boundary check: "five" / "diverse" must NOT match "IV" or "DID"
    const noFalsePositives = matchRelevantGlossaryEntries(
      'Five diverse firms derived solutions individually.',
      merged
    );
    expect(noFalsePositives.some((e) => e.term_en === 'IV')).toBe(false);
    expect(noFalsePositives.some((e) => e.term_en === 'DID')).toBe(false);

    // Many terms present -> strictly capped at maxEntries=12
    const richText = [
      'DID',
      'IV',
      'RDD',
      'RCT',
      'QSBS',
      'CBSA',
      'fixed effects',
      'parallel trends',
      'adverse selection',
      'carried interest',
      'angel investor',
      'triple-differences',
      'moral hazard',
      'endogeneity',
      'unicorn exit',
    ].join(' and ');
    const matched = matchRelevantGlossaryEntries(richText, merged, 12);
    expect(matched).toHaveLength(12);
    const formatted = formatGlossaryPromptBlock(matched);
    expect(formatted.startsWith('[术语表] ')).toBe(true);
    expect(formatted).toContain('QSBS=合格小企业股票（自定义）');
    expect(formatGlossaryPromptBlock([])).toBe('');
  });

  it('strips prompt echo, tags, code fences, and echoed paper titles cleanly', () => {
    const raw = [
      '```markdown',
      '<meta>',
      'title: Tax Incentives',
      '</meta>',
      '论文：Tax Incentives',
      '目标语言：zh-CN（第 2 / 5 段）',
      '当前翻译：第 2 页',
      'Tax Incentives',
      '<source_text>',
      '我们研究了合格小企业股票税收优惠对天使投资人的影响。',
      '</source_text>',
      '```',
    ].join('\n');

    const cleaned = stripPromptEcho(raw, { title: 'Tax Incentives' });
    expect(cleaned).toBe('我们研究了合格小企业股票税收优惠对天使投资人的影响。');
  });

  it('validates translation range strictly and reuses overlapping paragraphs + isolates (targetLang, style) variants', async () => {
    const requestFn = vi.fn(async (req: AiHttpRequest): Promise<AiHttpResponse> => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const sys = body.messages[0]!.content;
      const usr = body.messages[1]!.content;
      const styleTag = sys.includes('本科生友好导读') ? '通俗版' : '学术版';
      const paraMatch = /segment:\s*第\s*(\d+)/.exec(usr);
      const pNum = paraMatch?.[1] ?? '?';
      return {
        status: 200,
        bodyText: JSON.stringify({
          choices: [
            {
              message: {
                content: `论文：Fake Echo\n目标语言：zh-CN（第 ${pNum} / 5 段）\n译文第${pNum}段[${styleTag}]`,
              },
            },
          ],
        }),
      };
    });

    const transport: AiTransport = { request: requestFn };
    const client = new AiClient({ transport });
    const cache = new AiResponseCache();
    const plugin = new AiEconomicsTranslatorPlugin(
      client,
      async () => ({ providerConfig: PROVIDER_A, apiKey: 'sk-test' }),
      { cache }
    );
    const paragraphs = makeParagraphs();
    const paperMeta = {
      paper_id: 'p_range',
      title: 'Venture Capital and QSBS',
      chinese_title: '风险投资与合格小企业股票',
      author: 'Denes',
      year: 2024,
    };

    // Invalid ranges throw RangeError
    await expect(
      plugin.translateDocumentRange(paperMeta, [], { startParagraph: 1, endParagraph: 1 })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      plugin.translateDocumentRange(paperMeta, paragraphs, { startParagraph: 0, endParagraph: 2 })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      plugin.translateDocumentRange(paperMeta, paragraphs, { startParagraph: 4, endParagraph: 2 })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      plugin.translateDocumentRange(paperMeta, paragraphs, { startParagraph: 1, endParagraph: 6 })
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      plugin.translateDocumentRange(paperMeta, paragraphs, { startParagraph: 1.5, endParagraph: 3 })
    ).rejects.toBeInstanceOf(RangeError);
    expect(requestFn).toHaveBeenCalledTimes(0);

    // 1. Translate range [2, 4] in academic style -> 3 AI calls
    const progressEvents: Array<{ pIdx?: number; fromCache?: boolean }> = [];
    const res1 = await plugin.translateDocumentRange(paperMeta, paragraphs, {
      startParagraph: 2,
      endParagraph: 4,
      targetLang: 'zh-CN',
      style: 'academic',
      onSegmentDone: (ev) => {
        progressEvents.push({
          pIdx: ev.latestSegment.paragraphIndex,
          fromCache: ev.latestSegment.fromCache,
        });
      },
    });
    expect(requestFn).toHaveBeenCalledTimes(3);
    expect(res1.active_range).toEqual({ startParagraph: 2, endParagraph: 4 });
    expect(res1.full_translated_text).toBe(
      '译文第2段[学术版]\n\n译文第3段[学术版]\n\n译文第4段[学术版]'
    );
    expect(progressEvents.map((e) => e.pIdx)).toEqual([2, 3, 4]);

    // Check tail context and matched glossary injected for paragraph 3
    const req3Body = JSON.parse(requestFn.mock.calls[1]![0].body!) as {
      messages: Array<{ content: string }>;
    };
    expect(req3Body.messages[1]!.content).toContain('[术语表]');
    expect(req3Body.messages[1]!.content).toContain('[前文衔接]');

    // 2. Overlapping range [3, 5] -> reuses paragraphs 3 & 4, calls AI ONLY ONCE for paragraph 5!
    const overlapEvents: Array<{ pIdx?: number; fromCache?: boolean }> = [];
    const res2 = await plugin.translateDocumentRange(paperMeta, paragraphs, {
      startParagraph: 3,
      endParagraph: 5,
      targetLang: 'zh-CN',
      style: 'academic',
      existingCache: res1,
      onSegmentDone: (ev) => {
        overlapEvents.push({
          pIdx: ev.latestSegment.paragraphIndex,
          fromCache: ev.latestSegment.fromCache,
        });
      },
    });
    expect(requestFn).toHaveBeenCalledTimes(4);
    expect(res2.active_range).toEqual({ startParagraph: 3, endParagraph: 5 });
    expect(overlapEvents).toEqual([
      { pIdx: 3, fromCache: true },
      { pIdx: 4, fromCache: true },
      { pIdx: 5, fromCache: undefined },
    ]);

    // Same-source dual-view derivation
    const visibleActive = resolveVisibleTranslationSegments(res2, {
      scope: 'active_range',
      targetLang: 'zh-CN',
      style: 'academic',
    });
    expect(visibleActive.map((s) => s.paragraphIndex)).toEqual([3, 4, 5]);
    const visibleAll = resolveVisibleTranslationSegments(res2, {
      scope: 'all',
      targetLang: 'zh-CN',
      style: 'academic',
    });
    expect(visibleAll.map((s) => s.paragraphIndex)).toEqual([2, 3, 4, 5]);
    // Un-translated style returns [] instead of mixing academic output
    expect(
      resolveVisibleTranslationSegments(res2, {
        scope: 'active_range',
        targetLang: 'zh-CN',
        style: 'accessible',
      })
    ).toEqual([]);

    // 3. Translate [2, 3] in accessible style -> preserves academic variant too
    const res3 = await plugin.translateDocumentRange(paperMeta, paragraphs, {
      startParagraph: 2,
      endParagraph: 3,
      targetLang: 'zh-CN',
      style: 'accessible',
      existingCache: res2,
    });
    expect(requestFn).toHaveBeenCalledTimes(6);
    expect(
      resolveVisibleTranslationSegments(res3, {
        scope: 'all',
        targetLang: 'zh-CN',
        style: 'accessible',
      }).map((s) => s.translated)
    ).toEqual(['译文第2段[通俗版]', '译文第3段[通俗版]']);
    expect(
      resolveVisibleTranslationSegments(res3, {
        scope: 'all',
        targetLang: 'zh-CN',
        style: 'academic',
      }).map((s) => s.paragraphIndex)
    ).toEqual([2, 3, 4, 5]);

    // Legacy segments[] fallback compatibility
    const legacyCache: PaperFullTranslationCache = {
      schema_version: '1.1.0',
      paper_id: 'p_legacy',
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'OpenAI',
      model: 'gpt-4o-mini',
      source_fingerprint: 'fp',
      translated_at: '2026-01-01T00:00:00Z',
      total_segments: 1,
      completed_segments: 1,
      is_complete: true,
      segments: [{ index: 0, source: 'Legacy src', translated: 'Legacy zh' }],
      full_translated_text: 'Legacy zh',
    };
    expect(resolveVisibleTranslationSegments(legacyCache, { scope: 'active_range' })).toEqual([
      { index: 0, source: 'Legacy src', translated: 'Legacy zh' },
    ]);
  });

  it('caches selection translation and analysis tasks (1 network call, 0 on hit), supports skipCache and 1 JSON retry', async () => {
    let spAttempt = 0;
    const requestFn = vi.fn(async (req: AiHttpRequest): Promise<AiHttpResponse> => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const sys = body.messages[0]!.content;

      if (sys.includes('translatedText')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translatedText: '双重差分法评估政策净效应。',
                    sourceLang: 'en',
                    plainSummary: '比较实验组与对照组的趋势差。',
                    economicsTerms: [{ term: '双重差分法', original: 'DID', explanation: '因果识别方法' }],
                  }),
                },
              },
            ],
          }),
        };
      }

      if (sys.includes('6 栏结构化笔记')) {
        spAttempt += 1;
        if (spAttempt === 1) {
          // Malformed JSON on first attempt -> should retry once!
          return {
            status: 200,
            bodyText: JSON.stringify({ choices: [{ message: { content: 'not valid json {' } }] }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    basic_info: 'b',
                    research_question: 'r',
                    marginal_contribution: 'm',
                    mechanism_or_identification: 'i',
                    key_findings: 'k',
                    critical_thinking: 'c',
                  }),
                },
              },
            ],
          }),
        };
      }

      if (sys.includes('主题簇')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    clusters: [
                      {
                        cluster_id: 'c1',
                        name: 'DID 集群',
                        methodology_or_subfield: 'DID',
                        paper_ids: ['p1'],
                        commonalities: ['共同点'],
                        divergences: ['分歧'],
                        synthesis: '综合评价文本',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }

      if (sys.includes('滚动深度阅读分析')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    markdown_report: '## 滚动报告',
                    recommendations: [
                      {
                        title: 'Next Paper',
                        reason: 'Good fit',
                        suggested_source_name: 'NBER',
                        search_url: 'https://www.nber.org',
                      },
                    ],
                    carry_over_summary: {
                      topic_counts: { DID: 6 },
                      methodology_profile: ['DID'],
                      unresolved_questions_focus: ['平行趋势'],
                      recommended_titles_history: ['Next Paper'],
                      paper_one_line_fingerprints: [],
                      evolution_narrative: '演进叙事',
                    },
                  }),
                },
              },
            ],
          }),
        };
      }

      return {
        status: 200,
        bodyText: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({ markdown_commentary: '本周阅读稳健。' }),
              },
            },
          ],
        }),
      };
    });

    const cache = new AiResponseCache(null, 3);
    const client = new AiClient({ transport: { request: requestFn } });
    const plugin = new AiEconomicsTranslatorPlugin(
      client,
      async () => ({ providerConfig: PROVIDER_A, apiKey: 'sk-test' }),
      { cache }
    );

    // Selection translation cache hit -> 1 call total, not 2
    const sel1 = await plugin.translateSelection('DID measures policy effects.');
    const sel2 = await plugin.translateSelection('DID measures policy effects.');
    expect(sel1.translatedText).toBe(sel2.translatedText);
    expect(requestFn).toHaveBeenCalledTimes(1);

    // Single paper feedback: 1 malformed + 1 retry = 2 calls; then cache hit = 0 extra calls; spoiler-free check
    const spCallsBefore = requestFn.mock.calls.length;
    const spInput = {
      paper: {
        paper_id: 'p_sp',
        title: 'DID Study',
        chinese_title: 'DID 研究',
        author: 'A',
        year: 2025,
        journal: 'AER',
        tags: ['DID'],
      },
      fullText: 'We apply DID and IV methods.',
    };
    const sp1 = await generateSinglePaperFeedback(client, PROVIDER_A, 'sk', spInput, { cache });
    expect(sp1.columns.basic_info).toBe('b');
    expect(requestFn.mock.calls.length - spCallsBefore).toBe(2);

    const sp2 = await generateSinglePaperFeedback(client, PROVIDER_A, 'sk', spInput, { cache });
    expect(sp2.columns.basic_info).toBe('b');
    expect(requestFn.mock.calls.length - spCallsBefore).toBe(2);

    // skipCache bypasses cache
    await generateSinglePaperFeedback(client, PROVIDER_A, 'sk', spInput, {
      cache,
      skipCache: true,
    });
    expect(requestFn.mock.calls.length - spCallsBefore).toBe(3);

    // Knowledge clusters cache hit
    const kcBefore = requestFn.mock.calls.length;
    await generateKnowledgeClusters(
      client,
      PROVIDER_A,
      'sk',
      [{ paper_id: 'p1', title: 'P1', author: 'A', year: 2025, tags: ['DID'], notes_user: {} }],
      { cache }
    );
    await generateKnowledgeClusters(
      client,
      PROVIDER_A,
      'sk',
      [{ paper_id: 'p1', title: 'P1', author: 'A', year: 2025, tags: ['DID'], notes_user: {} }],
      { cache }
    );
    expect(requestFn.mock.calls.length - kcBefore).toBe(1);

    // Rolling batch cache hit
    const rbBefore = requestFn.mock.calls.length;
    const batch1 = [1, 2, 3, 4, 5, 6].map(makeBatchPaper);
    await generateRollingBatchReport(
      client,
      PROVIDER_A,
      'sk',
      { prevReport: null, batch6Papers: batch1, officialSources: ECONOMICS_PRESET_DATA.paper_sources },
      { cache }
    );
    await generateRollingBatchReport(
      client,
      PROVIDER_A,
      'sk',
      { prevReport: null, batch6Papers: batch1, officialSources: ECONOMICS_PRESET_DATA.paper_sources },
      { cache }
    );
    expect(requestFn.mock.calls.length - rbBefore).toBe(1);

    // Period review cache hit + LRU capacity enforcement (maxEntries = 3)
    const prBefore = requestFn.mock.calls.length;
    const prInput = {
      period_type: 'weekly' as const,
      period_key: '2026-W52',
      total_minutes: 120,
      completed_papers: 2,
    };
    await generatePeriodReview(client, PROVIDER_A, 'sk', prInput, { cache });
    await generatePeriodReview(client, PROVIDER_A, 'sk', prInput, { cache });
    expect(requestFn.mock.calls.length - prBefore).toBe(1);
    expect(cache.size).toBe(3);

    // Cache key sensitivity
    const k1 = buildAiCacheKey({
      taskType: 'paragraph_translate',
      normalizedText: 'hello',
      targetLang: 'zh-CN',
      style: 'academic',
      glossaryHash: computeGlossaryHash([]),
      modelId: 'm1',
    });
    const k2 = buildAiCacheKey({
      taskType: 'paragraph_translate',
      normalizedText: 'hello',
      targetLang: 'zh-CN',
      style: 'accessible',
      glossaryHash: computeGlossaryHash([]),
      modelId: 'm1',
    });
    expect(k1).not.toBe(k2);
  });

  it('merges ReaderPreferences with safe defaults and clamping', () => {
    expect(mergeReaderPreferences(undefined)).toEqual(DEFAULT_READER_PREFERENCES);
    const merged = mergeReaderPreferences({
      theme: 'night_ink',
      fontSizePx: 40,
      lineHeight: 1.0,
      showAnnotations: false,
    });
    expect(merged.theme).toBe('night_ink');
    expect(merged.fontFamily).toBe('serif');
    expect(merged.fontSizePx).toBe(22);
    expect(merged.lineHeight).toBe(1.5);
    expect(merged.showAnnotations).toBe(false);
  });
});
