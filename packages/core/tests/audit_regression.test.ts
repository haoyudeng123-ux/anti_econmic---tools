import { describe, expect, it } from 'vitest';
import {
  AiClient,
  AiEconomicsTranslatorPlugin,
  AiRequestError,
  buildAutoReadingSessions,
  buildOllamaTagsRequest,
  buildSanitizedPaperNotePackage,
  computePeriodStats,
  computeTotalSecondsFromSessions,
  createEmptyPaperSessionsFile,
  createEmptyUserNotes,
  decodeTextBuffer,
  formatBibTeX,
  isLibraryIndexConsistent,
  LIBRARY_INDEX_SCHEMA_VERSION,
  matchRelevantGlossaryEntries,
  parseGeminiResponse,
  segmentPdfPagesToParagraphs,
  splitDocumentIntoTranslationChunks,
  syncOpenQuestionsFromCriticalThinking,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
  type PaperMeta,
  type PdfVisualLine,
} from '../src/index.js';

function makeMeta(overrides: Partial<PaperMeta> = {}): PaperMeta {
  return {
    paper_id: 'p901',
    dir_name: 'p901_test',
    preset_id: null,
    title: 'Top 1% Income & Law_Policy #1 $100',
    chinese_title: '前1%收入分配',
    author: 'Daron Acemoglu and James Robinson',
    year: 2024,
    journal: 'AER',
    nobel_laureate_work: false,
    nobel_year: null,
    is_jep_open_access: false,
    free_access_hint: '',
    tier: '',
    tier_code: 'empirical',
    math_level: '',
    math_level_score: 0,
    suggested_stage: '测试',
    suggested_order: 1,
    tags: ['DID'],
    reason: '',
    source_rel_path: null,
    source_type: 'none',
    current_step: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_opened_at: null,
    ...overrides,
  };
}

describe('Audit Regression Suite: Core Parser, AI, Domain & Analytics', () => {
  it('keeps right-column body lines merged into natural paragraphs in two-column PDFs and does not merge cross-column headings', () => {
    const line = (text: string, x: number, y: number, width = 220, height = 10): PdfVisualLine => ({
      text,
      x,
      y,
      width,
      height,
      items: [],
    });

    const bodyLines: PdfVisualLine[] = [
      // Left column (x = 54)
      line('Left column first line of paragraph one with enough width', 54, 700, 220, 10),
      line('continues smoothly on the second line of left column', 54, 686, 220, 10),
      line('and finishes the left column paragraph cleanly.', 54, 672, 220, 10),
      line('1 Introduction', 54, 120, 120, 14),
      // Right column (x = 320, jumping back up to y = 700)
      line('2 Literature Review', 320, 700, 140, 14),
      line('Right column starts a new paragraph here with full width', 320, 680, 220, 10),
      line('and continues on the next line without being split apart', 320, 666, 220, 10),
      line('until the final sentence ends right here.', 320, 652, 220, 10),
    ];

    const res = segmentPdfPagesToParagraphs([
      { pageNumber: 1, bodyLines, footnotes: [], hasFootnoteRule: false },
    ]);

    const rightBody = res.paragraphs.find((p) => p.text.startsWith('Right column starts'));
    expect(rightBody).toBeDefined();
    expect(rightBody!.text).toContain('and continues on the next line');
    expect(rightBody!.text).toContain('until the final sentence ends right here.');

    const headings = res.paragraphs.filter((p) => p.blockType === 'heading');
    expect(headings.map((h) => h.text)).toEqual(['1 Introduction', '2 Literature Review']);
  });

  it('strips endpoint suffixes when building model-list URLs and preserves AbortError + HTTP status', async () => {
    const requestedUrls: string[] = [];
    const transport: AiTransport = {
      async request(req: AiHttpRequest, signal?: AbortSignal): Promise<AiHttpResponse> {
        requestedUrls.push(req.url);
        if (signal?.aborted) {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        if (req.url.includes('401-test')) {
          return { status: 401, bodyText: JSON.stringify({ error: { message: 'Unauthorized' } }) };
        }
        if (req.url.includes('/api/tags')) {
          return { status: 200, bodyText: JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }) };
        }
        if (req.url.includes('/v1beta/models')) {
          return {
            status: 200,
            bodyText: JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }),
          };
        }
        return { status: 200, bodyText: JSON.stringify({ data: [{ id: 'model-a' }] }) };
      },
    };

    expect(buildOllamaTagsRequest('http://127.0.0.1:11434/api/chat').url).toBe(
      'http://127.0.0.1:11434/api/tags'
    );

    const client = new AiClient({ transport });
    await client.listAvailableModels(
      {
        id: 'o1',
        provider: 'openai_compatible',
        label: 'OpenAI',
        baseUrl: 'https://api.example.com/v1/chat/completions',
        model: 'gpt-4o-mini',
      },
      'sk-test'
    );
    await client.listAvailableModels(
      {
        id: 'g1',
        provider: 'gemini',
        label: 'Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash',
      },
      'AIza-test'
    );
    await client.listAvailableModels(
      {
        id: 'a1',
        provider: 'anthropic',
        label: 'Anthropic',
        baseUrl: 'https://api.anthropic.com/v1/messages',
        model: 'claude-3-5-sonnet',
      },
      'sk-ant-test'
    );

    expect(requestedUrls).toEqual([
      'https://api.example.com/v1/models',
      'https://generativelanguage.googleapis.com/v1beta/models',
      'https://api.anthropic.com/v1/models',
    ]);

    // HTTP status is propagated onto AiRequestError
    await expect(
      client.chat(
        {
          id: 'err1',
          provider: 'openai_compatible',
          label: 'Err',
          baseUrl: 'https://401-test.example.com/v1',
          model: 'm',
        },
        'sk-test',
        { systemPrompt: 's', userPrompt: 'u' }
      )
    ).rejects.toSatisfy((err: unknown) => err instanceof AiRequestError && err.status === 401);

    // AbortError is preserved intact
    const ac = new AbortController();
    ac.abort();
    await expect(
      client.chat(
        {
          id: 'ab1',
          provider: 'openai_compatible',
          label: 'Ab',
          baseUrl: 'https://api.example.com/v1',
          model: 'm',
        },
        'sk-test',
        { systemPrompt: 's', userPrompt: 'u' },
        { signal: ac.signal }
      )
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('filters out Gemini 2.5 thought parts and enforces case-sensitive matching for uppercase glossary acronyms', () => {
    const geminiParsed = parseGeminiResponse(
      200,
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { text: 'internal chain of thought', thought: true },
                { text: '{"translatedText":"最终译文"}' },
              ],
            },
          },
        ],
      })
    );
    expect(geminiParsed.text).toBe('{"translatedText":"最终译文"}');

    const prose = 'Firms did not exit in the late 1990s; households ate more, see item (iv).';
    expect(matchRelevantGlossaryEntries(prose)).toEqual([]);

    const econometrics = 'We estimate LATE using IV and DID specifications.';
    const matched = matchRelevantGlossaryEntries(econometrics).map((e) => e.term_en);
    expect(matched).toEqual(['LATE', 'IV', 'DID']);
  });

  it('handles selection JSON with leading [1], Chinese chunking, and range fingerprint invalidation/partial abort', async () => {
    let callCount = 0;
    const provider: AiProviderConfig = {
      id: 'p1',
      provider: 'openai_compatible',
      label: 'Mock',
      baseUrl: 'https://api.example.com/v1',
      model: 'mock-m',
    };
    const transport: AiTransport = {
      async request(): Promise<AiHttpResponse> {
        callCount += 1;
        if (callCount === 1) {
          return {
            status: 200,
            bodyText: JSON.stringify({
              choices: [
                {
                  message: {
                    content:
                      '[1] {"translatedText":"因果识别","sourceLang":"en","plainSummary":"直觉解释","economicsTerms":[]}',
                  },
                },
              ],
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: `译文-${callCount}` } }],
          }),
        };
      },
    };

    const client = new AiClient({ transport });
    const plugin = new AiEconomicsTranslatorPlugin(client, async () => ({
      providerConfig: provider,
      apiKey: 'sk-test',
    }));

    const sel = await plugin.translateSelection('causal identification', 'zh-CN');
    expect(sel.translatedText).toBe('因果识别');
    expect(sel.plainSummary).toBe('直觉解释');

    // Chinese text without spaces splits cleanly at Chinese punctuation
    const longZh = `${'经济学研究稀缺资源的有效配置。'.repeat(25)}`;
    const chunks = splitDocumentIntoTranslationChunks(longZh, 220);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 220 && c.endsWith('。'))).toBe(true);

    // Stale fingerprint cache is discarded & aborted range only records actually translated endParagraph
    const ac = new AbortController();
    const res = await plugin.translateDocumentRange(
      makeMeta(),
      [
        { index: 1, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'New paragraph one.' },
        { index: 2, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'New paragraph two.' },
        { index: 3, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'New paragraph three.' },
      ],
      {
        startParagraph: 1,
        endParagraph: 3,
        signal: ac.signal,
        existingCache: {
          schema_version: '2.0.0',
          paper_id: 'p901',
          target_lang: 'zh-CN',
          style: 'academic',
          provider: 'Old',
          model: 'old',
          source_fingerprint: 'stale_fingerprint',
          translated_at: '2026-01-01T00:00:00.000Z',
          total_segments: 1,
          completed_segments: 1,
          is_complete: true,
          segments: [],
          full_translated_text: '',
          paragraph_variants: {
            'zh-CN::academic': {
              99: {
                paragraphIndex: 99,
                source: 'stale',
                translated: 'stale',
                translated_at: '2026-01-01T00:00:00.000Z',
                style: 'academic',
                target_lang: 'zh-CN',
                model: 'old',
              },
            },
          },
        },
        onSegmentDone: () => {
          ac.abort();
        },
      }
    );

    expect(res.paragraph_translations?.[99]).toBeUndefined();
    expect(res.translated_ranges).toEqual([
      expect.objectContaining({ startParagraph: 1, endParagraph: 1 }),
    ]);
  });

  it('fixes midnight session ghost record, URL ? false positives, duplicate tag double counting, BibTeX escaping, UTF-16 BOM, and duplicate index detection', () => {
    // 1. Exact midnight boundary produces 1 session, no 0-second ghost on next day
    const start = new Date(2026, 2, 31, 23, 30, 0, 0);
    const end = new Date(2026, 3, 1, 0, 0, 0, 0);
    const sessions = buildAutoReadingSessions({ step: 1, start, end });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.formatted).toBe('23:30-23:59, 2026/03/31');

    // NaN duration does not poison total seconds
    const sessFile = createEmptyPaperSessionsFile('p901');
    sessFile.sessions.push({
      id: 's1',
      step: 1,
      start_iso: start.toISOString(),
      end_iso: end.toISOString(),
      duration_seconds: Number.NaN,
      formatted: '23:30-23:59, 2026/03/31',
      entry_mode: 'auto',
    });
    expect(computeTotalSecondsFromSessions(sessFile)).toBe(0);

    // 2. URL query string ? is not extracted as an open question
    const qs = syncOpenQuestionsFromCriticalThinking(
      '参考链接 https://scholar.google.com/scholar?q=akerlof&hl=en\n识别假设是否满足排他性约束？',
      []
    );
    expect(qs).toHaveLength(1);
    expect(qs[0]!.text).toContain('识别假设是否满足排他性约束');

    // 3. Duplicate paper tags are not double-counted in computePeriodStats
    const stats = computePeriodStats(
      [
        {
          paper_id: 'p901',
          title: 'T',
          chinese_title: '',
          tags: ['DID', ' DID '],
          is_read: false,
          first_completed_at: null,
          total_minutes: 30,
          sessions: [
            {
              id: 's1',
              step: 1,
              start_iso: '2026-03-10T10:00:00.000Z',
              end_iso: '2026-03-10T10:30:00.000Z',
              duration_seconds: 1800,
              formatted: '10:00-10:30, 2026/03/10',
              entry_mode: 'auto',
            },
          ],
        },
      ],
      'monthly',
      new Date(2026, 2, 15)
    );
    expect(stats.tagDistribution[0]).toMatchObject({ tag: 'DID', minutes: 30, paperCount: 1 });

    // 4. BibTeX escaping & "and" author split
    const bib = formatBibTeX(makeMeta());
    expect(bib).toContain('@article{acemoglu2024top,');
    expect(bib).toContain('Top 1\\% Income \\& Law\\_Policy \\#1 \\$100');

    // 5. UTF-16LE BOM decoding
    const utf16Text = 'Hello 经济学';
    const utf16Bytes = new Uint8Array(2 + utf16Text.length * 2);
    utf16Bytes[0] = 0xff;
    utf16Bytes[1] = 0xfe;
    for (let i = 0; i < utf16Text.length; i += 1) {
      const code = utf16Text.charCodeAt(i);
      utf16Bytes[2 + i * 2] = code & 0xff;
      utf16Bytes[2 + i * 2 + 1] = code >> 8;
    }
    expect(decodeTextBuffer(utf16Bytes).text).toBe(utf16Text);

    // 6. Duplicate index entries fail consistency check
    expect(
      isLibraryIndexConsistent(
        {
          schema_version: LIBRARY_INDEX_SCHEMA_VERSION,
          updated_at: '2026-01-01T00:00:00.000Z',
          papers: [
            { dir_name: 'p001_a' } as never,
            { dir_name: 'p001_a' } as never,
          ],
        },
        ['p001_a']
      )
    ).toBe(false);

    // 7. Friend share redacts forward-slash Windows paths and Bearer tokens
    const notes = createEmptyUserNotes();
    notes.basic_info = 'Located at C:/Users/alice/paper.pdf with Bearer abcdefghijklmnop';
    const pkg = buildSanitizedPaperNotePackage({
      meta: makeMeta(),
      notesUser: notes,
      notesAiRef: null,
      sessions: createEmptyPaperSessionsFile('p901'),
      extractedText: null,
    });
    expect(pkg.notes_user.basic_info).not.toContain('alice');
    expect(pkg.notes_user.basic_info).not.toContain('abcdefghijklmnop');
  });
});
