import { describe, expect, it } from 'vitest';
import {
  aggregateQuestionBank,
  AiClient,
  AiRequestError,
  buildFallbackClipboardPrompt,
  buildKnowledgeTimeline,
  buildRollingPrompt,
  buildSinglePaperFeedbackPrompt,
  computePeriodStats,
  ECONOMICS_PRESET_DATA,
  extractAvailableTags,
  generateKnowledgeClusters,
  generatePeriodReview,
  generateRollingBatchReport,
  generateSinglePaperFeedback,
  groupQuestionsByPaper,
  maskApiKey,
  OfflineModeBlockedError,
  parseAiJsonResponse,
  parseFallbackSinglePaperFeedback,
  selectEligibleRollingBatchPapers,
  summarizeQuestionBank,
  truncatePaperText,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
  type LibraryIndexItem,
  type RollingBatchPaperInput,
} from '@anti-economic/core';

class MockAiTransport implements AiTransport {
  readonly requests: AiHttpRequest[] = [];
  constructor(
    private readonly responder: (req: AiHttpRequest, index: number) => AiHttpResponse | Promise<AiHttpResponse>
  ) {}

  async request(req: AiHttpRequest): Promise<AiHttpResponse> {
    this.requests.push(req);
    return this.responder(req, this.requests.length - 1);
  }
}

function makeBatchPaper(index: number): RollingBatchPaperInput {
  return {
    paper_id: `p_${String(index).padStart(3, '0')}`,
    title: `Paper Title ${index}`,
    author: `Author ${index}`,
    year: 2000 + index,
    tags: index <= 6 ? ['信息不对称', '微观基础'] : ['因果推断', 'DID'],
    total_minutes: 60 + index,
    notes_user: {
      basic_info: `UNIQUE_BASIC_NOTE_MARKER_${index}_END`,
      research_question: `UNIQUE_RQ_MARKER_${index}_END`,
      marginal_contribution: `UNIQUE_CONTRIB_MARKER_${index}_END`,
      mechanism_or_identification: `UNIQUE_MECH_MARKER_${index}_END`,
      key_findings: `UNIQUE_FINDING_MARKER_${index}_END`,
      critical_thinking: `UNIQUE_CRITIC_MARKER_${index}_END?`,
      other_text: '',
    },
  };
}

describe('M2 AI Engine, Rolling 6 State Machine & Analytics Smoke', () => {
  it('builds and parses Gemini, OpenAI-compatible, Anthropic, and Ollama protocols', async () => {
    const mock = new MockAiTransport((req) => {
      if (req.url.includes(':generateContent')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Gemini ' }, { text: 'OK' }] } }],
          }),
        };
      }
      if (req.url.endsWith('/chat/completions')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: 'OpenAI-Compatible OK' } }],
          }),
        };
      }
      if (req.url.endsWith('/v1/messages')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            content: [{ type: 'text', text: 'Anthropic OK' }],
          }),
        };
      }
      if (req.url.endsWith('/api/tags')) {
        return {
          status: 200,
          bodyText: JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:latest' }] }),
        };
      }
      return {
        status: 200,
        bodyText: JSON.stringify({ message: { content: 'Ollama OK' } }),
      };
    });

    const client = new AiClient({ transport: mock });

    const geminiCfg: AiProviderConfig = {
      id: 'g1',
      provider: 'gemini',
      label: 'Google AI Studio',
      baseUrl: 'https://generativelanguage.googleapis.com/',
      model: 'gemini-2.5-flash',
    };
    const gRes = await client.chat(geminiCfg, 'AIzaSyTestSecretKey9f2a', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
    });
    expect(gRes.text).toBe('Gemini OK');
    expect(mock.requests[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    );
    expect(mock.requests[0].headers['x-goog-api-key']).toBe('AIzaSyTestSecretKey9f2a');

    const deepseekCfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1///',
      model: 'deepseek-chat',
    };
    const oRes = await client.chat(deepseekCfg, 'sk-deepseek-1234abcd', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
    });
    expect(oRes.text).toBe('OpenAI-Compatible OK');
    expect(mock.requests[1].url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(mock.requests[1].headers.Authorization).toBe('Bearer sk-deepseek-1234abcd');

    const claudeCfg: AiProviderConfig = {
      id: 'a1',
      provider: 'anthropic',
      label: 'Claude',
      baseUrl: 'https://api.anthropic.com/',
      model: 'claude-3-7-sonnet-latest',
    };
    const aRes = await client.chat(claudeCfg, 'sk-ant-9999xxxx', {
      systemPrompt: 'sys',
      userPrompt: 'usr',
    });
    expect(aRes.text).toBe('Anthropic OK');
    expect(mock.requests[2].url).toBe('https://api.anthropic.com/v1/messages');
    expect(mock.requests[2].headers['x-api-key']).toBe('sk-ant-9999xxxx');
    expect(mock.requests[2].headers['anthropic-version']).toBe('2023-06-01');

    const ollamaCfg: AiProviderConfig = {
      id: 'ol1',
      provider: 'ollama',
      label: 'Local Ollama',
      baseUrl: '',
      model: 'qwen2.5:7b',
    };
    const conn = await client.testConnection(ollamaCfg, '');
    expect(conn.ok).toBe(true);
    expect(conn.models).toEqual(['qwen2.5:7b', 'llama3.2:latest']);
    const olRes = await client.chat(ollamaCfg, '', { systemPrompt: 'sys', userPrompt: 'usr' });
    expect(olRes.text).toBe('Ollama OK');
    expect(mock.requests[4].url).toBe('http://127.0.0.1:11434/api/chat');
    expect(JSON.parse(mock.requests[4].body!).stream).toBe(false);
  });

  it('enforces offline guard, key masking, error sanitization, text truncation, and tolerant JSON parsing', async () => {
    expect(maskApiKey('sk-1234569f2a')).toBe('****9f2a');
    expect(maskApiKey('ab')).toBe('****');

    const longText = '经济学'.repeat(5000);
    const clipped = truncatePaperText(longText, 12000);
    expect(clipped.length).toBeLessThan(longText.length);
    expect(clipped).toContain('已按上限 12000 字符截取');

    const fenced = parseAiJsonResponse<{ ok: number }>(
      '说明文字如下：\n```json\n{"ok": 42, "note": "a{b}c"}\n```\n结束。'
    );
    expect(fenced.ok).toBe(42);

    const mock = new MockAiTransport((req) => {
      if (req.url.includes('127.0.0.1')) {
        return { status: 200, bodyText: JSON.stringify({ message: { content: 'Local OK' } }) };
      }
      return { status: 401, bodyText: JSON.stringify({ error: { message: 'bad key sk-secret9999' } }) };
    });

    const client = new AiClient({
      transport: mock,
      isOfflineMode: true,
      allowLocalLoopbackWhenOffline: true,
    });

    await expect(
      client.chat(
        {
          id: 'cloud',
          provider: 'openai_compatible',
          label: 'Cloud',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        'sk-secret9999',
        { systemPrompt: 's', userPrompt: 'u' }
      )
    ).rejects.toBeInstanceOf(OfflineModeBlockedError);

    const localRes = await client.chat(
      {
        id: 'local',
        provider: 'ollama',
        label: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen2.5:7b',
      },
      '',
      { systemPrompt: 's', userPrompt: 'u' }
    );
    expect(localRes.text).toBe('Local OK');

    client.setOfflineMode(true, false);
    await expect(
      client.chat(
        {
          id: 'local',
          provider: 'ollama',
          label: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434',
          model: 'qwen2.5:7b',
        },
        '',
        { systemPrompt: 's', userPrompt: 'u' }
      )
    ).rejects.toBeInstanceOf(OfflineModeBlockedError);

    client.setOfflineMode(false, true);
    await expect(
      client.chat(
        {
          id: 'cloud',
          provider: 'openai_compatible',
          label: 'Cloud',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        'sk-secret9999',
        { systemPrompt: 's', userPrompt: 'u' }
      )
    ).rejects.toThrowError(AiRequestError);

    try {
      await client.chat(
        {
          id: 'cloud',
          provider: 'openai_compatible',
          label: 'Cloud',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o-mini',
        },
        'sk-secret9999',
        { systemPrompt: 's', userPrompt: 'u' }
      );
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-secret9999');
    }
  });

  it('generates isolated single-paper 6-column AI feedback with all fields locked', async () => {
    const mock = new MockAiTransport(() => ({
      status: 200,
      bodyText: JSON.stringify({
        choices: [
          {
            message: {
              content:
                '```json\n' +
                JSON.stringify({
                  basic_info: '叶坦 (1998)，《中国社会科学》——考据“经济学”译名演变与本土学科渊源。',
                  research_question: '中国近现代“经济学”概念与学科意识是如何萌生和定名的？',
                  marginal_contribution: '系统梳理严复、梁启超与传统经世济民思想的学术谱系。',
                  mechanism_or_identification: '历史文献考据与概念史比较方法。',
                  key_findings: '1. 经世济民为传统内核；2. 译名从富国策、生计学最终定型为经济学。',
                  critical_thinking: '现代实证范式下如何与传统经济史考据互补？',
                }) +
                '\n```',
            },
          },
        ],
      }),
    }));

    const client = new AiClient({ transport: mock });
    const prompt = buildSinglePaperFeedbackPrompt({
      paper: {
        paper_id: 'p011_ye_tan',
        title: 'Tracing the Roots of Chinese Economics',
        chinese_title: '“中国经济学”寻根',
        author: '叶坦',
        year: 1998,
        journal: '中国社会科学',
        tags: ['经济史', '概念史'],
      },
      fullText: '本文考察中国经济学概念的源流……',
    });
    expect(prompt.userPrompt).toContain('叶坦');

    const aiRef = await generateSinglePaperFeedback(
      client,
      {
        id: 'o1',
        provider: 'openai_compatible',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
      },
      'sk-test',
      {
        paper: {
          paper_id: 'p011_ye_tan',
          title: 'Tracing the Roots of Chinese Economics',
          chinese_title: '“中国经济学”寻根',
          author: '叶坦',
          year: 1998,
          journal: '中国社会科学',
          tags: ['经济史', '概念史'],
        },
        fullText: '本文考察中国经济学概念的源流……',
      }
    );

    expect(aiRef.paper_id).toBe('p011_ye_tan');
    expect(aiRef.columns.basic_info).toContain('叶坦');
    expect(Object.values(aiRef.unlocked_fields).every((v) => v === false)).toBe(true);
  });

  it('enforces Rolling 6-paper incremental state machine without leaking batch 1 raw notes into batch 2', async () => {
    const batch1 = [1, 2, 3, 4, 5, 6].map(makeBatchPaper);
    const batch2 = [7, 8, 9, 10, 11, 12].map(makeBatchPaper);

    const mock = new MockAiTransport((req) => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const userMsg = body.messages[1].content;
      const isSecond = userMsg.includes('carry_over_summary');
      return {
        status: 200,
        bodyText: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  markdown_report: isSecond
                    ? '## 第 2 期演进报告\n### 兴趣变化与思维进步\n从微观直觉转向因果识别。'
                    : '## 第 1 期分析报告\n建立经济学直觉。',
                  recommendations: [
                    {
                      title: isSecond ? 'Minimum Wages and Employment' : 'Signaling in Markets',
                      reason: '深化识别策略与理论基础',
                      suggested_source_name: 'AEA（美国经济学会）官网',
                      search_url: 'https://www.aeaweb.org',
                    },
                  ],
                  carry_over_summary: {
                    topic_counts: isSecond ? { 信息不对称: 6, 因果推断: 6 } : { 信息不对称: 6 },
                    methodology_profile: isSecond ? ['博弈均衡', 'DID 因果识别'] : ['博弈均衡'],
                    unresolved_questions_focus: ['平行趋势检验边界'],
                    recommended_titles_history: ['Signaling in Markets'],
                    paper_one_line_fingerprints: (isSecond ? batch2 : batch1).map((p) => ({
                      paper_id: p.paper_id,
                      line: `指纹_${p.paper_id}`,
                    })),
                    evolution_narrative: isSecond
                      ? '由经典直觉进阶到实证因果识别。'
                      : '完成前 6 篇经典直觉搭建。',
                  },
                }),
              },
            },
          ],
        }),
      };
    });

    const client = new AiClient({ transport: mock });
    const cfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };

    const report1 = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: null,
      batch6Papers: batch1,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(report1.batch_index).toBe(1);
    expect(report1.paper_range).toEqual([1, 6]);
    expect(report1.carry_over_summary.all_included_paper_ids).toHaveLength(6);

    // Verify prompt for batch 2 excludes ALL raw markers from batch 1
    const prompt2 = buildRollingPrompt({
      prevReport: report1,
      batch6Papers: batch2,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(prompt2.userPrompt).toContain(report1.carry_over_summary.evolution_narrative);
    expect(prompt2.userPrompt).toContain('UNIQUE_BASIC_NOTE_MARKER_7_END');
    expect(prompt2.userPrompt).not.toContain('UNIQUE_BASIC_NOTE_MARKER_1_END');
    expect(prompt2.userPrompt).not.toContain('UNIQUE_CRITIC_MARKER_6_END');
    expect(prompt2.userPrompt).toContain('兴趣变化与思维进步');

    // Reject overlap with historical papers
    expect(() =>
      buildRollingPrompt({
        prevReport: report1,
        batch6Papers: [batch1[0], ...batch2.slice(0, 5)],
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      })
    ).toThrowError(/防重/);

    // Reject non-6 length
    expect(() =>
      buildRollingPrompt({
        prevReport: report1,
        batch6Papers: batch2.slice(0, 5),
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      })
    ).toThrowError(/恰好 6 篇/);

    const report2 = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: report1,
      batch6Papers: batch2,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(report2.batch_index).toBe(2);
    expect(report2.paper_range).toEqual([7, 12]);
    expect(report2.carry_over_summary.cumulative_read_count).toBe(12);
    expect(report2.carry_over_summary.all_included_paper_ids).toHaveLength(12);

    const selection = selectEligibleRollingBatchPapers(
      [...batch1, ...batch2].map((b, i) => ({
        paper_id: b.paper_id,
        is_read: true,
        first_completed_at: `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`,
      })),
      [report1]
    );
    expect(selection.nextBatchIndex).toBe(2);
    expect(selection.readyBatch6?.map((p) => p.paper_id)).toEqual(batch2.map((b) => b.paper_id));
  });

  it('supports knowledge clusters, period review, fallback clipboard, and analytics pure functions', async () => {
    const mock = new MockAiTransport((req) => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const sys = body.messages[0].content;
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
                        cluster_id: 'did_policy',
                        name: '双重差分与最低工资评估',
                        methodology_or_subfield: 'DID',
                        paper_ids: ['p1', 'p2'],
                        commonalities: ['利用地区政策外生冲击'],
                        divergences: ['样本行业覆盖不同'],
                        synthesis: '两篇研究共同展示了自然实验识别策略的威力。',
                      },
                    ],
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
                content: JSON.stringify({
                  markdown_commentary: '本周阅读节奏稳定，建议下周加强识别策略批判提问。',
                }),
              },
            },
          ],
        }),
      };
    });

    const client = new AiClient({ transport: mock });
    const cfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };

    const clusters = await generateKnowledgeClusters(client, cfg, 'sk-test', [
      { paper_id: 'p1', title: 'P1', author: 'A', year: 1994, tags: ['DID'], notes_user: {} },
      { paper_id: 'p2', title: 'P2', author: 'B', year: 2000, tags: ['DID'], notes_user: {} },
    ]);
    expect(clusters.clusters).toHaveLength(1);
    expect(clusters.clusters[0].paper_ids).toEqual(['p1', 'p2']);

    const stats = computePeriodStats(
      [
        {
          paper_id: 'p1',
          title: 'P1',
          tags: ['DID', '劳动经济学'],
          is_read: true,
          first_completed_at: '2026-12-23T15:00:00.000Z',
          sessions: [
            {
              id: 's1',
              step: 2,
              start_iso: '2026-12-23T12:00:00.000Z',
              end_iso: '2026-12-23T12:30:00.000Z',
              duration_seconds: 1800,
              formatted: '20:00-20:30, 2026/12/23',
              entry_mode: 'auto',
            },
          ],
        },
      ],
      'weekly',
      new Date(2026, 11, 23)
    );
    expect(stats.totalMinutes).toBe(30);
    expect(stats.completedPapersCount).toBe(1);
    expect(stats.preferredTimeSlot?.slot).toBe('evening');
    expect(stats.tagDistribution.map((t) => t.tag).sort()).toEqual(['DID', '劳动经济学'].sort());

    const review = await generatePeriodReview(client, cfg, 'sk-test', {
      period_type: 'weekly',
      period_key: stats.periodKey,
      total_minutes: stats.totalMinutes,
      completed_papers: stats.completedPapersCount,
    });
    expect(review.markdown_commentary).toContain('阅读节奏');

    // Fallback clipboard prompt & manual paste backfill
    const fallback = buildFallbackClipboardPrompt({
      kind: 'single_paper_feedback',
      input: {
        paper: {
          paper_id: 'p1',
          title: 'P1',
          chinese_title: '测试论文',
          author: 'Author',
          year: 2026,
          journal: 'JEP',
          tags: ['DID'],
        },
        fullText: '正文内容',
      },
    });
    expect(fallback.combinedPrompt).toContain('测试论文');
    const backfilled = parseFallbackSinglePaperFeedback(
      JSON.stringify({
        basic_info: 'b',
        research_question: 'r',
        marginal_contribution: 'm',
        mechanism_or_identification: 'i',
        key_findings: 'k',
        critical_thinking: 'c',
      }),
      'p1'
    );
    expect(backfilled.unlocked_fields.basic_info).toBe(false);

    // Timeline & Question bank
    const libItems: LibraryIndexItem[] = [
      {
        paper_id: 'p1',
        dir_name: 'p1',
        preset_id: null,
        title: 'P1',
        chinese_title: '论文一',
        author: 'A',
        year: 1994,
        journal: 'AER',
        tags: ['DID', '劳动'],
        tier_code: 'custom',
        suggested_order: null,
        current_step: 5,
        is_read: true,
        completed_count: 7,
        missing_keys: [],
        missing_labels: [],
        total_minutes: 30,
        open_questions_count: 2,
        unresolved_questions_count: 1,
        has_source: true,
        source_type: 'md',
        last_opened_at: '2026-12-23T14:00:00.000Z',
        first_completed_at: '2026-12-23T15:00:00.000Z',
        updated_at: '2026-12-23T15:00:00.000Z',
      },
    ];
    expect(extractAvailableTags(libItems)).toHaveLength(2);
    expect(extractAvailableTags(libItems)).toEqual(
      expect.arrayContaining([
        { tag: 'DID', count: 1 },
        { tag: '劳动', count: 1 },
      ])
    );
    expect(buildKnowledgeTimeline(libItems, { tags: ['DID'], onlyRead: true })).toHaveLength(1);

    const qSource = [
      {
        paper_id: 'p1',
        title: 'P1',
        chinese_title: '论文一',
        author: 'A',
        year: 1994,
        tags: ['DID'],
        open_questions: [
          { id: 'q1', text: '平行趋势假设如何检验？', resolved: false, createdAt: '2026-12-23T10:00:00Z' },
          { id: 'q2', text: '安慰剂检验怎么做？', resolved: true, createdAt: '2026-12-23T09:00:00Z' },
        ],
      },
    ];
    expect(aggregateQuestionBank(qSource, { status: 'unresolved' })).toHaveLength(1);
    expect(groupQuestionsByPaper(qSource)[0].unresolvedCount).toBe(1);
    expect(summarizeQuestionBank(qSource)).toEqual({
      totalCount: 2,
      unresolvedCount: 1,
      resolvedCount: 1,
      papersWithQuestionsCount: 1,
    });
  });
});
