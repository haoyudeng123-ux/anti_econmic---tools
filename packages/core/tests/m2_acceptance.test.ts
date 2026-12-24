import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  aggregateQuestionBank,
  AiClient,
  AiRequestError,
  buildFallbackClipboardPrompt,
  buildKnowledgeTimeline,
  buildRollingPrompt,
  buildSinglePaperFeedbackPrompt,
  collectArchivedPaperIds,
  computePeriodStats,
  DEFAULT_PAPER_MAX_CHARS,
  ECONOMICS_PRESET_DATA,
  extractAvailableTags,
  generateKnowledgeClusters,
  generatePeriodReview,
  generateRollingBatchReport,
  generateSinglePaperFeedback,
  groupQuestionsByPaper,
  isLocalLoopbackUrl,
  maskApiKey,
  OfflineModeBlockedError,
  parseAiJsonResponse,
  parseFallbackKnowledgeClusters,
  parseFallbackPeriodReview,
  parseFallbackRollingBatchReport,
  parseFallbackSinglePaperFeedback,
  sanitizeErrorMessage,
  selectEligibleRollingBatchPapers,
  summarizeQuestionBank,
  truncatePaperTextWithMeta,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
  type LibraryIndexItem,
  type PaperAnalyticsInput,
  type RollingBatchPaperInput,
  type RollingBatchReport,
} from '@anti-economic/core';

class CapturingMockTransport implements AiTransport {
  readonly requests: AiHttpRequest[] = [];

  constructor(
    private readonly handler: (
      req: AiHttpRequest,
      callIndex: number
    ) => AiHttpResponse | Promise<AiHttpResponse>
  ) {}

  async request(req: AiHttpRequest): Promise<AiHttpResponse> {
    this.requests.push(req);
    return this.handler(req, this.requests.length - 1);
  }
}

function makeCanaryBatchPaper(
  index: number,
  overrides: Partial<RollingBatchPaperInput> = {}
): RollingBatchPaperInput {
  return {
    paper_id: `p_${String(index).padStart(3, '0')}`,
    title: `Economic Study ${index}`,
    author: `Economist ${index}`,
    year: 1990 + index,
    tags: index <= 6 ? ['货币起源', '制度变迁'] : index <= 12 ? ['因果推断', 'DID'] : ['宏观增长', 'TFP'],
    total_minutes: 45 + index * 2,
    notes_user: {
      basic_info: `CANARY_NOTE_BASIC_${index}_UNIQUE_TOKEN`,
      research_question: `CANARY_NOTE_RQ_${index}_UNIQUE_TOKEN`,
      marginal_contribution: `CANARY_NOTE_CONTRIB_${index}_UNIQUE_TOKEN`,
      mechanism_or_identification: `CANARY_NOTE_MECH_${index}_UNIQUE_TOKEN`,
      key_findings: `CANARY_NOTE_FINDING_${index}_UNIQUE_TOKEN`,
      critical_thinking: `CANARY_NOTE_CRITIC_${index}_UNIQUE_TOKEN?`,
      other_text: `CANARY_NOTE_OTHER_${index}_UNIQUE_TOKEN`,
    },
    ai_ref_summary: `CANARY_AI_REF_${index}_UNIQUE_TOKEN`,
    ...overrides,
  };
}

describe('M2 Acceptance: Multi-Protocol Construction, Parsing & Truncation', () => {
  it('constructs and parses Gemini, OpenAI-compatible (incl. keyless LM Studio), Anthropic multi-block, and Ollama', async () => {
    const transport = new CapturingMockTransport((req) => {
      if (req.url.includes(':generateContent')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: 'Gemini Part 1 ' }, { text: 'Part 2' }],
                },
              },
            ],
          }),
        };
      }
      if (req.url.endsWith('/chat/completions')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: [{ type: 'text', text: 'OpenAI Array ' }, { type: 'text', text: 'Response' }],
                },
              },
            ],
          }),
        };
      }
      if (req.url.endsWith('/v1/messages')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            content: [
              { type: 'thinking', thinking: 'internal chain' },
              { type: 'text', text: 'Claude ' },
              { type: 'text', text: 'MultiBlock' },
            ],
          }),
        };
      }
      if (req.url.endsWith('/api/tags')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            models: [{ name: 'qwen2.5:14b' }, { model: 'deepseek-r1:8b' }],
          }),
        };
      }
      return {
        status: 200,
        bodyText: JSON.stringify({
          message: { content: 'Ollama Local Reply' },
        }),
      };
    });

    const client = new AiClient({ transport });

    // 1. Gemini API (baseUrl with /v1beta suffix normalized cleanly)
    const geminiCfg: AiProviderConfig = {
      id: 'gem',
      provider: 'gemini',
      label: 'Google AI Studio',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
      model: 'gemini-2.5-pro',
      temperature: 0.2,
      maxTokens: 1024,
    };
    const gRes = await client.chat(geminiCfg, 'AIzaSyTestKey1234567890', {
      systemPrompt: 'sys-gemini',
      userPrompt: 'usr-gemini',
    });
    expect(gRes.text).toBe('Gemini Part 1 Part 2');
    const gReq = transport.requests[0];
    expect(gReq.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent'
    );
    expect(gReq.headers['x-goog-api-key']).toBe('AIzaSyTestKey1234567890');
    const gBody = JSON.parse(gReq.body!);
    expect(gBody.systemInstruction.parts[0].text).toBe('sys-gemini');
    expect(gBody.contents[0]).toEqual({ role: 'user', parts: [{ text: 'usr-gemini' }] });
    expect(gBody.generationConfig).toEqual({ temperature: 0.2, maxOutputTokens: 1024 });

    // 2. OpenAI-compatible (DeepSeek/Qwen/OpenRouter with trailing slashes)
    const qwenCfg: AiProviderConfig = {
      id: 'qwen',
      provider: 'openai_compatible',
      label: 'Qwen',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1///',
      model: 'qwen-plus',
    };
    const qRes = await client.chat(qwenCfg, 'sk-qwen-abcdef1234', {
      systemPrompt: 'sys-qwen',
      userPrompt: 'usr-qwen',
    });
    expect(qRes.text).toBe('OpenAI Array Response');
    const qReq = transport.requests[1];
    expect(qReq.url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
    expect(qReq.headers.Authorization).toBe('Bearer sk-qwen-abcdef1234');
    const qBody = JSON.parse(qReq.body!);
    expect(qBody.model).toBe('qwen-plus');
    expect(qBody.messages).toEqual([
      { role: 'system', content: 'sys-qwen' },
      { role: 'user', content: 'usr-qwen' },
    ]);

    // 2b. LM Studio (OpenAI-compatible without API key -> omits Authorization header)
    const lmStudioCfg: AiProviderConfig = {
      id: 'lms',
      provider: 'openai_compatible',
      label: 'LM Studio',
      baseUrl: 'http://127.0.0.1:1234/v1/',
      model: 'local-econ-model',
    };
    await client.chat(lmStudioCfg, '', { systemPrompt: 's', userPrompt: 'u' });
    const lmsReq = transport.requests[2];
    expect(lmsReq.url).toBe('http://127.0.0.1:1234/v1/chat/completions');
    expect(lmsReq.headers.Authorization).toBeUndefined();

    // 3. Anthropic Claude
    const claudeCfg: AiProviderConfig = {
      id: 'ant',
      provider: 'anthropic',
      label: 'Anthropic',
      baseUrl: 'https://api.anthropic.com/v1/',
      model: 'claude-3-7-sonnet-latest',
    };
    const aRes = await client.chat(claudeCfg, 'sk-ant-api03-xyz999', {
      systemPrompt: 'sys-claude',
      userPrompt: 'usr-claude',
      maxTokens: 2048,
    });
    expect(aRes.text).toBe('Claude MultiBlock');
    const aReq = transport.requests[3];
    expect(aReq.url).toBe('https://api.anthropic.com/v1/messages');
    expect(aReq.headers['x-api-key']).toBe('sk-ant-api03-xyz999');
    expect(aReq.headers['anthropic-version']).toBe('2023-06-01');
    const aBody = JSON.parse(aReq.body!);
    expect(aBody.system).toBe('sys-claude');
    expect(aBody.max_tokens).toBe(2048);
    expect(aBody.messages).toEqual([{ role: 'user', content: 'usr-claude' }]);

    // 4. Ollama (/api/tags probe + /api/chat stream:false)
    const ollamaCfg: AiProviderConfig = {
      id: 'oll',
      provider: 'ollama',
      label: 'Ollama',
      baseUrl: 'http://127.0.0.1:11434/',
      model: 'qwen2.5:14b',
    };
    const tagsRes = await client.testConnection(ollamaCfg, '');
    expect(tagsRes.ok).toBe(true);
    expect(tagsRes.models).toEqual(['qwen2.5:14b', 'deepseek-r1:8b']);
    expect(transport.requests[4].method).toBe('GET');
    expect(transport.requests[4].url).toBe('http://127.0.0.1:11434/api/tags');

    const missingModelRes = await client.testConnection(
      { ...ollamaCfg, model: 'nonexistent-model' },
      ''
    );
    expect(missingModelRes.ok).toBe(false);
    expect(missingModelRes.message).toContain('nonexistent-model');

    const olChat = await client.chat(ollamaCfg, '', { systemPrompt: 's', userPrompt: 'u' });
    expect(olChat.text).toBe('Ollama Local Reply');
    const olReq = transport.requests[6];
    expect(olReq.url).toBe('http://127.0.0.1:11434/api/chat');
    expect(JSON.parse(olReq.body!).stream).toBe(false);
  });

  it('truncates long papers at 12,000 chars with marker and parses fenced/noisy JSON tolerantly', () => {
    const exact12k = 'A'.repeat(DEFAULT_PAPER_MAX_CHARS);
    const exactMeta = truncatePaperTextWithMeta(exact12k);
    expect(exactMeta.truncated).toBe(false);
    expect(exactMeta.text).toBe(exact12k);
    expect(exactMeta.keptChars).toBe(12_000);

    const over12k = '经济'.repeat(6500); // 13,000 chars
    const clippedMeta = truncatePaperTextWithMeta(over12k);
    expect(clippedMeta.truncated).toBe(true);
    expect(clippedMeta.originalLength).toBe(13_000);
    expect(clippedMeta.keptChars).toBe(12_000);
    expect(clippedMeta.text.startsWith(over12k.slice(0, 12_000))).toBe(true);
    expect(clippedMeta.text).toContain('原文共 13000 字符');
    expect(clippedMeta.text).toContain('截取正文前 12000 字符');

    // Tolerant JSON parsing with prose + code fences + validator selection
    const noisy = [
      '好的，以下是分析结果：',
      '```json',
      '{"wrong": true}',
      '```',
      '修正后的完整 JSON 如下：',
      '```JSON',
      '{"target": "ok", "nested": {"brace": "{inside string}"}}',
      '```',
      '希望这有帮助。',
    ].join('\n');

    const extracted = parseAiJsonResponse<{ target: string }>(
      noisy,
      (val): val is { target: string } =>
        typeof val === 'object' && val !== null && (val as Record<string, unknown>).target === 'ok'
    );
    expect(extracted.target).toBe('ok');

    // Unfenced JSON wrapped in prose
    const proseWrapped = '模型返回：{"status":"success","items":[1,2,3]} 以上为全部内容。';
    expect(parseAiJsonResponse<{ status: string; items: number[] }>(proseWrapped)).toEqual({
      status: 'success',
      items: [1, 2, 3],
    });

    expect(() => parseAiJsonResponse('   ')).toThrow();
    expect(() => parseAiJsonResponse('这里没有任何JSON数据')).toThrow();
  });
});

describe('M2 Acceptance: Secret Masking, Offline Guard & Fallback Clipboard', () => {
  it('masks API keys and strips raw keys from HTTP error messages across all protocols', async () => {
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('abcd')).toBe('****');
    expect(maskApiKey('sk-proj-9876543210wxyz')).toBe('****wxyz');

    const rawSecret = 'sk-super-secret-token-998877';
    const gemSecret = 'AIzaSySecretTokenValue123456';
    const sanitized = sanitizeErrorMessage(
      `Authorization: Bearer ${rawSecret} failed; x-goog-api-key: ${gemSecret}; raw=${rawSecret}`,
      [rawSecret, gemSecret]
    );
    expect(sanitized).not.toContain(rawSecret);
    expect(sanitized).not.toContain(gemSecret);

    const errorTransport = new CapturingMockTransport(() => ({
      status: 403,
      bodyText: JSON.stringify({
        error: { message: `Invalid key ${rawSecret} or ${gemSecret}` },
      }),
    }));
    const client = new AiClient({ transport: errorTransport });

    let caughtErr: unknown;
    try {
      await client.chat(
        {
          id: 'c1',
          provider: 'openai_compatible',
          label: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o',
        },
        rawSecret,
        { systemPrompt: 's', userPrompt: 'u' }
      );
    } catch (err) {
      caughtErr = err;
    }

    expect(caughtErr).toBeInstanceOf(AiRequestError);
    expect((caughtErr as Error).message).not.toContain(rawSecret);
    expect((caughtErr as Error).message).not.toContain('AIzaSySecretTokenValue');
  });

  it('enforces OfflineModeBlockedError for external endpoints and respects loopback allow flag', async () => {
    expect(isLocalLoopbackUrl('http://127.0.0.1:11434/api/chat')).toBe(true);
    expect(isLocalLoopbackUrl('http://localhost:1234/v1')).toBe(true);
    expect(isLocalLoopbackUrl('http://[::1]:11434/api/chat')).toBe(true);
    expect(isLocalLoopbackUrl('https://api.deepseek.com/v1')).toBe(false);

    const transport = new CapturingMockTransport(() => ({
      status: 200,
      bodyText: JSON.stringify({
        message: { content: 'Loopback OK' },
        choices: [{ message: { content: 'LM Studio Loopback OK' } }],
        models: [{ name: 'qwen2.5:7b' }],
      }),
    }));

    const client = new AiClient({
      transport,
      isOfflineMode: true,
      allowLocalLoopbackWhenOffline: true,
    });

    // External providers blocked without even calling transport
    const externalConfigs: AiProviderConfig[] = [
      { id: 'g', provider: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
      { id: 'o', provider: 'openai_compatible', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      { id: 'a', provider: 'anthropic', label: 'Claude', baseUrl: 'https://api.anthropic.com', model: 'claude-3-7-sonnet-latest' },
      { id: 'ro', provider: 'ollama', label: 'Remote Ollama', baseUrl: 'http://192.168.1.88:11434', model: 'qwen2.5:7b' },
    ];
    for (const cfg of externalConfigs) {
      await expect(
        client.chat(cfg, 'sk-key', { systemPrompt: 's', userPrompt: 'u' })
      ).rejects.toBeInstanceOf(OfflineModeBlockedError);
    }
    expect(transport.requests).toHaveLength(0);

    // Loopback Ollama & LM Studio allowed when allowLocalLoopbackWhenOffline = true
    const olRes = await client.chat(
      { id: 'ol', provider: 'ollama', label: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
      '',
      { systemPrompt: 's', userPrompt: 'u' }
    );
    expect(olRes.text).toBe('Loopback OK');

    const lmRes = await client.chat(
      { id: 'lm', provider: 'openai_compatible', label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: 'local' },
      '',
      { systemPrompt: 's', userPrompt: 'u' }
    );
    expect(lmRes.text).toBe('LM Studio Loopback OK');

    // Strict offline mode blocks even 127.0.0.1 Ollama chat and /api/tags
    client.setOfflineMode(true, false);
    await expect(
      client.chat(
        { id: 'ol', provider: 'ollama', label: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
        '',
        { systemPrompt: 's', userPrompt: 'u' }
      )
    ).rejects.toBeInstanceOf(OfflineModeBlockedError);
    await expect(client.listOllamaModels('http://127.0.0.1:11434')).rejects.toBeInstanceOf(
      OfflineModeBlockedError
    );
  });

  it('builds fallback clipboard prompts and backfills structured responses for all 4 task kinds', () => {
    // 1. Single paper
    const spPrompt = buildFallbackClipboardPrompt({
      kind: 'single_paper_feedback',
      input: {
        paper: {
          paper_id: 'p001',
          title: 'The Economic Organisation of a P.O.W. Camp',
          chinese_title: '战俘营里的经济组织',
          author: 'R. A. Radford',
          year: 1945,
          journal: 'Economica',
          tags: ['货币起源'],
        },
        fullText: 'Cigarettes became the universally accepted medium of exchange.',
      },
    });
    expect(spPrompt.combinedPrompt).toContain('战俘营里的经济组织');
    const spParsed = parseFallbackSinglePaperFeedback(
      '```json\n' +
        JSON.stringify({
          basic_info: 'Radford (1945), Economica',
          research_question: '货币自发形成机制',
          marginal_contribution: '战俘营田野记录',
          mechanism_or_identification: '实物配给冲击观察',
          key_findings: '香烟充当货币并随供给波动',
          critical_thinking: '非吸烟者效用如何度量？',
        }) +
        '\n```',
      'p001'
    );
    expect(spParsed.paper_id).toBe('p001');
    expect(Object.values(spParsed.unlocked_fields).every((v) => v === false)).toBe(true);

    // 2. Rolling batch
    const batch1 = [1, 2, 3, 4, 5, 6].map((i) => makeCanaryBatchPaper(i));
    const rbPrompt = buildFallbackClipboardPrompt({
      kind: 'rolling_batch',
      params: {
        prevReport: null,
        batch6Papers: batch1,
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      },
    });
    expect(rbPrompt.title).toContain('第 1 期');
    const rbParsed = parseFallbackRollingBatchReport(
      JSON.stringify({
        markdown_report: '## 第 1 期分析\n完成 6 篇经典文献。',
        recommendations: [
          {
            title: 'The Use of Knowledge in Society',
            reason: '深化价格信息机制直觉',
            suggested_source_name: 'AEA',
            search_url: 'https://www.aeaweb.org',
          },
        ],
        carry_over_summary: {
          topic_counts: { 货币起源: 6 },
          methodology_profile: ['直觉分析'],
          unresolved_questions_focus: ['价格形成边界'],
          recommended_titles_history: ['The Use of Knowledge in Society'],
          paper_one_line_fingerprints: batch1.map((b) => ({ paper_id: b.paper_id, line: 'fp' })),
          evolution_narrative: '已完成第一批 6 篇基础阅读。',
        },
      }),
      {
        prevReport: null,
        batch6Papers: batch1,
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      }
    );
    expect(rbParsed.batch_index).toBe(1);
    expect(rbParsed.included_paper_ids).toHaveLength(6);

    // 3. Knowledge clusters (with hallucinated paper_id filtered out)
    const kcPrompt = buildFallbackClipboardPrompt({
      kind: 'knowledge_clusters',
      papers: [
        { paper_id: 'p1', title: 'P1', author: 'A', year: 1945, tags: ['货币'], notes_user: {} },
      ],
    });
    expect(kcPrompt.combinedPrompt).toContain('p1');
    const kcParsed = parseFallbackKnowledgeClusters(
      JSON.stringify({
        clusters: [
          {
            cluster_id: 'c1',
            name: '货币与价格',
            methodology_or_subfield: '价格机制',
            paper_ids: ['p1', 'hallucinated_p999'],
            commonalities: ['均讨论自发秩序'],
            divergences: ['场景不同'],
            synthesis: '综述说明自发秩序与信息协调。',
          },
        ],
      }),
      new Set(['p1'])
    );
    expect(kcParsed.clusters[0].paper_ids).toEqual(['p1']);

    // 4. Period review
    const prInput = {
      period_type: 'monthly' as const,
      period_key: '2026-12',
      total_minutes: 320,
      completed_papers: 4,
    };
    const prPrompt = buildFallbackClipboardPrompt({ kind: 'period_review', input: prInput });
    expect(prPrompt.title).toContain('2026-12');
    const prParsed = parseFallbackPeriodReview(
      JSON.stringify({ markdown_commentary: '本月阅读 320 分钟，完成 4 篇。' }),
      prInput
    );
    expect(prParsed.period_type).toBe('monthly');
    expect(prParsed.total_minutes).toBe(320);
  });
});

describe('M2 Acceptance: Single-Paper Anti-Spoiler Isolation', () => {
  it('excludes all user notes from single-paper prompt and keeps all 6 unlocked_fields false', async () => {
    const userNoteSentinel = 'USER_PRIVATE_NOTE_SHOULD_NEVER_BE_SENT_TO_AI';
    const transport = new CapturingMockTransport(() => ({
      status: 200,
      bodyText: JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                basic_info: '叶坦 (1998), 《中国社会科学》',
                research_question: '“中国经济学”语源与学科确立过程',
                marginal_contribution: '区分传统经世之学与现代西学意义经济学',
                mechanism_or_identification: '跨文献史料考证与语义比较',
                key_findings: '1905 年梁启超最早使用现代意义“经济学”',
                critical_thinking: '中西概念互译对当代本土经济学建构有何启发？',
              }),
            },
          },
        ],
      }),
    }));

    const client = new AiClient({ transport });
    const prompt = buildSinglePaperFeedbackPrompt({
      paper: {
        paper_id: 'p011',
        title: 'Tracing Chinese Economics',
        chinese_title: '“中国经济学”寻根',
        author: '叶坦',
        year: 1998,
        journal: '《中国社会科学》',
        tags: ['经济思想史'],
      },
      fullText: '中国现今经济学的“根”在哪里……',
    });
    expect(prompt.systemPrompt).not.toContain(userNoteSentinel);
    expect(prompt.userPrompt).not.toContain(userNoteSentinel);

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
          paper_id: 'p011',
          title: 'Tracing Chinese Economics',
          chinese_title: '“中国经济学”寻根',
          author: '叶坦',
          year: 1998,
          journal: '《中国社会科学》',
          tags: ['经济思想史'],
        },
        fullText: '中国现今经济学的“根”在哪里……',
      }
    );

    const sentPayload = transport.requests[0].body!;
    expect(sentPayload).not.toContain(userNoteSentinel);
    expect(aiRef.unlocked_fields).toEqual({
      basic_info: false,
      research_question: false,
      marginal_contribution: false,
      mechanism_or_identification: false,
      key_findings: false,
      critical_thinking: false,
    });
  });
});

describe('M2 Acceptance: Rolling 6-Paper Gold Standard (5 -> 6 -> 12 -> 18)', () => {
  it('blocks trigger at 5 papers, orders batch 1 at 6 (incl. Ye Tan 1998), and isolates history at 12 and 18', async () => {
    const yeTanText = await fs.readFile(
      path.resolve(import.meta.dirname, 'fixtures/ye_tan_1998.md'),
      'utf8'
    );

    // 1. Only 5 completed papers -> readyBatch6 must be null
    const fiveCompleted = [1, 2, 3, 4, 5].map((i) => ({
      paper_id: `p_${String(i).padStart(3, '0')}`,
      is_read: true,
      first_completed_at: `2026-12-0${i}T10:00:00.000Z`,
    }));
    const sixthUnread = {
      paper_id: 'p_006',
      is_read: false,
      first_completed_at: null,
    };
    const selAt5 = selectEligibleRollingBatchPapers([...fiveCompleted, sixthUnread], []);
    expect(selAt5.nextBatchIndex).toBe(1);
    expect(selAt5.pendingOrdered).toHaveLength(5);
    expect(selAt5.readyBatch6).toBeNull();

    // 2. Complete 6th paper (Ye Tan 1998, completed earlier timestamp to test sorting by first_completed_at) + 7th later
    const candidates18 = Array.from({ length: 18 }, (_, idx) => {
      const n = idx + 1;
      // Intentionally shuffle completion timestamps within each group of 6
      const day = n === 6 ? 1 : n === 1 ? 6 : n;
      return {
        paper_id: `p_${String(n).padStart(3, '0')}`,
        is_read: true,
        first_completed_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
      };
    });

    const selAt6 = selectEligibleRollingBatchPapers(candidates18.slice(0, 6), []);
    expect(selAt6.readyBatch6?.map((p) => p.paper_id)).toEqual([
      'p_006',
      'p_002',
      'p_003',
      'p_004',
      'p_005',
      'p_001',
    ]);

    const allPapers18: RollingBatchPaperInput[] = Array.from({ length: 18 }, (_, idx) => {
      const n = idx + 1;
      if (n === 6) {
        return makeCanaryBatchPaper(6, {
          title: '“中国经济学”寻根',
          author: '叶坦',
          year: 1998,
          tags: ['经济思想史', '中国经济学'],
          notes_user: {
            basic_info: 'CANARY_NOTE_BASIC_6_UNIQUE_TOKEN 叶坦(1998)《中国社会科学》',
            research_question: 'CANARY_NOTE_RQ_6_UNIQUE_TOKEN ' + yeTanText.slice(0, 40),
            marginal_contribution: 'CANARY_NOTE_CONTRIB_6_UNIQUE_TOKEN',
            mechanism_or_identification: 'CANARY_NOTE_MECH_6_UNIQUE_TOKEN',
            key_findings: 'CANARY_NOTE_FINDING_6_UNIQUE_TOKEN',
            critical_thinking: 'CANARY_NOTE_CRITIC_6_UNIQUE_TOKEN?',
            other_text: 'CANARY_NOTE_OTHER_6_UNIQUE_TOKEN',
          },
        });
      }
      return makeCanaryBatchPaper(n);
    });

    const batch1Papers = allPapers18.slice(0, 6);
    const batch2Papers = allPapers18.slice(6, 12);
    const batch3Papers = allPapers18.slice(12, 18);

    const transport = new CapturingMockTransport((req) => {
      const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
      const userPrompt = body.messages[1].content;
      const batchNo = userPrompt.includes('第 13-18 篇')
        ? 3
        : userPrompt.includes('第 7-12 篇')
          ? 2
          : 1;
      const currentBatch = batchNo === 1 ? batch1Papers : batchNo === 2 ? batch2Papers : batch3Papers;

      return {
        status: 200,
        bodyText: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  markdown_report:
                    batchNo === 1
                      ? '## 第 1 期（1-6 篇）深度分析'
                      : `## 第 ${batchNo} 期演进报告\n### 兴趣变化与思维进步\n相比第 ${batchNo - 1} 期，分析维度进一步深化。`,
                  recommendations: [
                    {
                      title: `Recommended Next Paper For Batch ${batchNo + 1}`,
                      reason: '承接当前研究方法演进',
                      suggested_source_name: 'NBER',
                      search_url: 'https://www.nber.org',
                    },
                  ],
                  carry_over_summary: {
                    topic_counts: { 经济思想史: 1, 因果推断: batchNo >= 2 ? 6 : 0 },
                    methodology_profile: [`Phase_${batchNo}_Method`],
                    unresolved_questions_focus: [`Batch_${batchNo}_Focus`],
                    recommended_titles_history: [`Recommended Next Paper For Batch ${batchNo + 1}`],
                    paper_one_line_fingerprints: currentBatch.map((p) => ({
                      paper_id: p.paper_id,
                      line: `COMPACT_FP_${p.paper_id}`,
                    })),
                    evolution_narrative: `COMPACT_EVOLUTION_NARRATIVE_BATCH_${batchNo}`,
                  },
                }),
              },
            },
          ],
        }),
      };
    });

    const client = new AiClient({ transport });
    const cfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };

    // Generate Batch 1 (1-6)
    const report1: RollingBatchReport = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: null,
      batch6Papers: batch1Papers,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(report1.batch_index).toBe(1);
    expect(report1.paper_range).toEqual([1, 6]);
    expect(report1.recommendations[0].search_url).toBe('https://www.nber.org');

    // Generate Batch 2 (7-12) and inspect captured HTTP payload
    const report2: RollingBatchReport = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: report1,
      batch6Papers: batch2Papers,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(report2.batch_index).toBe(2);
    expect(report2.paper_range).toEqual([7, 12]);
    expect(report2.carry_over_summary.all_included_paper_ids).toHaveLength(12);

    const httpBody2 = transport.requests[1].body!;
    expect(httpBody2).toContain('COMPACT_EVOLUTION_NARRATIVE_BATCH_1');
    expect(httpBody2).toContain('兴趣变化与思维进步');
    expect(httpBody2).toContain('https://www.aeaweb.org');
    expect(httpBody2).toContain('https://www.ncpssd.cn');
    for (let i = 7; i <= 12; i += 1) {
      expect(httpBody2).toContain(`CANARY_NOTE_BASIC_${i}_UNIQUE_TOKEN`);
    }
    for (let i = 1; i <= 6; i += 1) {
      expect(httpBody2).not.toContain(`CANARY_NOTE_BASIC_${i}_UNIQUE_TOKEN`);
      expect(httpBody2).not.toContain(`CANARY_NOTE_RQ_${i}_UNIQUE_TOKEN`);
      expect(httpBody2).not.toContain(`CANARY_NOTE_CRITIC_${i}_UNIQUE_TOKEN`);
      expect(httpBody2).not.toContain(`CANARY_AI_REF_${i}_UNIQUE_TOKEN`);
    }

    // Generate Batch 3 (13-18)
    const selAt18 = selectEligibleRollingBatchPapers(candidates18, [report1, report2]);
    expect(selAt18.nextBatchIndex).toBe(3);
    expect(selAt18.allArchivedIds).toHaveLength(12);
    expect(selAt18.readyBatch6?.map((p) => p.paper_id)).toEqual(
      batch3Papers.map((p) => p.paper_id)
    );

    const report3: RollingBatchReport = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: report2,
      batch6Papers: batch3Papers,
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });
    expect(report3.batch_index).toBe(3);
    expect(report3.paper_range).toEqual([13, 18]);
    expect(report3.carry_over_summary.cumulative_read_count).toBe(18);
    expect(collectArchivedPaperIds([report1, report2, report3])).toHaveLength(18);

    const httpBody3 = transport.requests[2].body!;
    expect(httpBody3).toContain('COMPACT_EVOLUTION_NARRATIVE_BATCH_2');
    for (let i = 13; i <= 18; i += 1) {
      expect(httpBody3).toContain(`CANARY_NOTE_BASIC_${i}_UNIQUE_TOKEN`);
    }
    // Hard assertion: NONE of papers 1..12 canary notes/ai_ref leak into batch 3 HTTP payload
    for (let i = 1; i <= 12; i += 1) {
      expect(httpBody3).not.toContain(`CANARY_NOTE_BASIC_${i}_UNIQUE_TOKEN`);
      expect(httpBody3).not.toContain(`CANARY_NOTE_FINDING_${i}_UNIQUE_TOKEN`);
      expect(httpBody3).not.toContain(`CANARY_NOTE_CRITIC_${i}_UNIQUE_TOKEN`);
      expect(httpBody3).not.toContain(`CANARY_AI_REF_${i}_UNIQUE_TOKEN`);
    }

    // Re-inclusion of ANY historical paper ID from batch 1 (e.g. p_001) or batch 2 (p_008) into batch 3 MUST throw
    expect(() =>
      buildRollingPrompt({
        prevReport: report2,
        batch6Papers: [batch1Papers[0], ...batch3Papers.slice(0, 5)],
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      })
    ).toThrow(/防重/);
    expect(() =>
      buildRollingPrompt({
        prevReport: report2,
        batch6Papers: [batch2Papers[1], ...batch3Papers.slice(0, 5)],
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      })
    ).toThrow(/防重/);
  });
});

describe('M2 Acceptance: Knowledge Clusters, Period Review & Analytics', () => {
  it('computes weekly/monthly/yearly period stats, time-of-day habits, and tag distributions accurately', () => {
    const papers: PaperAnalyticsInput[] = [
      {
        paper_id: 'p1',
        title: 'Paper 1',
        tags: ['DID', '劳动经济学'],
        is_read: true,
        first_completed_at: '2026-12-23T12:00:00.000Z', // inside week 2026-W52 & Dec 2026
        sessions: [
          {
            id: 's_morning_early',
            step: 1,
            start_iso: '2026-12-21T07:00:00.000Z',
            end_iso: '2026-12-21T07:10:00.000Z',
            duration_seconds: 600,
            formatted: '07:00-07:10, 2026/12/21', // Mon (morning_early)
            entry_mode: 'auto',
          },
          {
            id: 's_evening',
            step: 2,
            start_iso: '2026-12-23T20:00:00.000Z',
            end_iso: '2026-12-23T21:00:00.000Z',
            duration_seconds: 3600,
            formatted: '20:00-21:00, 2026/12/23', // Wed (evening)
            entry_mode: 'auto',
          },
          {
            id: 's_prev_month',
            step: 1,
            start_iso: '2026-11-10T10:00:00.000Z',
            end_iso: '2026-11-10T10:30:00.000Z',
            duration_seconds: 1800,
            formatted: '10:00-10:30, 2026/11/10', // Nov 2026 -> only in yearly 2026
            entry_mode: 'manual',
          },
        ],
      },
      {
        paper_id: 'p2',
        title: 'Paper 2',
        tags: ['DID', '宏观'],
        is_read: false,
        first_completed_at: null,
        sessions: [
          {
            id: 's_late_night',
            step: 3,
            start_iso: '2026-12-24T23:00:00.000Z',
            end_iso: '2026-12-24T23:30:00.000Z',
            duration_seconds: 1800,
            formatted: '23:00-23:30, 2026/12/24', // Thu (late_night)
            entry_mode: 'auto',
          },
        ],
      },
    ];

    const refDate = new Date(2026, 11, 23); // 2026-12-23 (Wed)
    const weekly = computePeriodStats(papers, 'weekly', refDate);
    expect(weekly.trendBuckets).toHaveLength(7);
    expect(weekly.totalSeconds).toBe(6000);
    expect(weekly.totalMinutes).toBe(100);
    expect(weekly.sessionsCount).toBe(3);
    expect(weekly.completedPapersCount).toBe(1);
    expect(weekly.preferredTimeSlot?.slot).toBe('evening');
    expect(weekly.tagDistribution.find((t) => t.tag === 'DID')).toEqual({
      tag: 'DID',
      seconds: 6000,
      minutes: 100,
      paperCount: 2,
    });

    const monthly = computePeriodStats(papers, 'monthly', refDate);
    expect(monthly.periodKey).toBe('2026-12');
    expect(monthly.trendBuckets).toHaveLength(31);
    expect(monthly.totalSeconds).toBe(6000);

    const leapFeb = computePeriodStats(papers, 'monthly', new Date(2024, 1, 15));
    expect(leapFeb.periodKey).toBe('2024-02');
    expect(leapFeb.trendBuckets).toHaveLength(29);
    expect(leapFeb.preferredTimeSlot).toBeNull();

    const yearly = computePeriodStats(papers, 'yearly', refDate);
    expect(yearly.periodKey).toBe('2026');
    expect(yearly.trendBuckets).toHaveLength(12);
    expect(yearly.totalSeconds).toBe(7800); // includes Nov session
    expect(yearly.totalMinutes).toBe(130);
    expect(yearly.trendBuckets[10].minutes).toBe(30); // Nov
    expect(yearly.trendBuckets[11].minutes).toBe(100); // Dec
  });

  it('builds knowledge timelines, aggregates cross-library open questions, and generates AI clusters/reviews', async () => {
    const items: LibraryIndexItem[] = [
      {
        paper_id: 'p1',
        dir_name: 'p1',
        preset_id: 1,
        title: 'POW Camp',
        chinese_title: '战俘营',
        author: 'Radford',
        year: 1945,
        journal: 'Economica',
        tags: ['货币起源', '通胀'],
        tier_code: 'intuition',
        suggested_order: 1,
        current_step: 5,
        is_read: true,
        completed_count: 7,
        missing_keys: [],
        missing_labels: [],
        total_minutes: 50,
        open_questions_count: 2,
        unresolved_questions_count: 1,
        has_source: true,
        source_type: 'pdf',
        last_opened_at: '2026-12-23T08:00:00.000Z',
        first_completed_at: '2026-12-23T12:00:00.000Z',
        updated_at: '2026-12-23T12:00:00.000Z',
      },
      {
        paper_id: 'p2',
        dir_name: 'p2',
        preset_id: 6,
        title: 'Minimum Wages',
        chinese_title: '最低工资',
        author: 'Card & Krueger',
        year: 1994,
        journal: 'AER',
        tags: ['DID', '通胀'],
        tier_code: 'empirical',
        suggested_order: 8,
        current_step: 2,
        is_read: false,
        completed_count: 3,
        missing_keys: ['mechanism_or_identification', 'key_findings', 'critical_thinking', 'other'],
        missing_labels: ['核心机制/识别策略', '核心结论', '我的批判与疑问', '其他'],
        total_minutes: 25,
        open_questions_count: 1,
        unresolved_questions_count: 1,
        has_source: false,
        source_type: 'none',
        last_opened_at: '2026-12-23T15:00:00.000Z',
        first_completed_at: null,
        updated_at: '2026-12-23T15:00:00.000Z',
      },
    ];

    expect(extractAvailableTags(items)[0]).toEqual({ tag: '通胀', count: 2 });
    expect(buildKnowledgeTimeline(items, { onlyRead: true }).map((e) => e.paper_id)).toEqual(['p1']);
    expect(
      buildKnowledgeTimeline(items, { sortBy: 'year', sortOrder: 'desc' }).map((e) => e.paper_id)
    ).toEqual(['p2', 'p1']);
    expect(
      buildKnowledgeTimeline(items, { sortBy: 'opened_at', sortOrder: 'desc' }).map((e) => e.paper_id)
    ).toEqual(['p2', 'p1']);
    expect(
      buildKnowledgeTimeline(items, { tags: ['did'], searchQuery: 'card' }).map((e) => e.paper_id)
    ).toEqual(['p2']);

    const qSources = [
      {
        paper_id: 'p1',
        title: 'POW Camp',
        chinese_title: '战俘营',
        author: 'Radford',
        year: 1945,
        tags: ['货币起源'],
        open_questions: [
          { id: 'q1', text: '非吸烟者如何接受香烟？', resolved: false, createdAt: '2026-12-23T09:00:00Z' },
          { id: 'q2', text: '战俘营汇率为何波动？', resolved: true, createdAt: '2026-12-23T10:00:00Z' },
        ],
      },
      {
        paper_id: 'p2',
        title: 'Minimum Wages',
        chinese_title: '最低工资',
        author: 'Card & Krueger',
        year: 1994,
        tags: ['DID'],
        open_questions: [
          { id: 'q3', text: '如何检验平行趋势假设？', resolved: false, createdAt: '2026-12-23T11:00:00Z' },
        ],
      },
    ];

    const allQ = aggregateQuestionBank(qSources);
    expect(allQ.map((e) => e.question.id)).toEqual(['q3', 'q1', 'q2']); // unresolved newest first, then resolved
    expect(aggregateQuestionBank(qSources, { status: 'resolved' }).map((e) => e.question.id)).toEqual(['q2']);
    expect(aggregateQuestionBank(qSources, { paperId: 'p1', status: 'unresolved' })).toHaveLength(1);
    expect(aggregateQuestionBank(qSources, { searchQuery: '平行趋势' })).toHaveLength(1);
    expect(groupQuestionsByPaper(qSources, { status: 'unresolved' })).toHaveLength(2);
    expect(summarizeQuestionBank(qSources)).toEqual({
      totalCount: 3,
      unresolvedCount: 2,
      resolvedCount: 1,
      papersWithQuestionsCount: 2,
    });

    const transport = new CapturingMockTransport((req) => {
      const body = JSON.parse(req.body!) as { system: string };
      if (body.system.includes('主题簇')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  clusters: [
                    {
                      cluster_id: 'cluster_1',
                      name: '货币与实证对比',
                      methodology_or_subfield: '田野观察与DID',
                      paper_ids: ['p1', 'p2', 'fake_id'],
                      commonalities: ['关注真实经济约束'],
                      divergences: ['定性田野 vs 准实验计量'],
                      synthesis: '形成从经济直觉到因果识别的互补视角。',
                    },
                  ],
                }),
              },
            ],
          }),
        };
      }
      return {
        status: 200,
        bodyText: JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                markdown_commentary: '本周投入 75 分钟，完成 1 篇精读，建议补齐 DID 识别假设盲区。',
              }),
            },
          ],
        }),
      };
    });

    const client = new AiClient({ transport });
    const claudeCfg: AiProviderConfig = {
      id: 'ant',
      provider: 'anthropic',
      label: 'Claude',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-3-7-sonnet-latest',
    };

    const clusters = await generateKnowledgeClusters(client, claudeCfg, 'sk-ant-test', [
      { paper_id: 'p1', title: 'POW Camp', author: 'Radford', year: 1945, tags: ['货币'], notes_user: {} },
      { paper_id: 'p2', title: 'Minimum Wages', author: 'Card', year: 1994, tags: ['DID'], notes_user: {} },
    ]);
    expect(clusters.clusters[0].paper_ids).toEqual(['p1', 'p2']);

    const review = await generatePeriodReview(client, claudeCfg, 'sk-ant-test', {
      period_type: 'weekly',
      period_key: '2026-W52',
      total_minutes: 75,
      completed_papers: 1,
      unresolved_questions_count: 2,
    });
    expect(review.markdown_commentary).toContain('75 分钟');
  });
});
