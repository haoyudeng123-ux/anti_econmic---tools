import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AiCacheFile, AppConfig, PaperAnnotationsFile } from '@anti-economic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandlerFn = (event: unknown, ...args: any[]) => Promise<unknown> | unknown;

const { registeredHandlers, sentWebContentsEvents, mockElectron } = vi.hoisted(() => {
  const handlers = new Map<string, IpcHandlerFn>();
  const sentEvents: Array<{ channel: string; payload: unknown }> = [];
  const electronMock = {
    app: {
      getPath: () => os.tmpdir(),
      getVersion: () => '0.1.0',
    },
    ipcMain: {
      handle: (channel: string, listener: IpcHandlerFn) => {
        handlers.set(channel, listener);
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const s = buf.toString('utf8');
        return s.startsWith('enc:') ? s.slice(4) : s;
      },
    },
    clipboard: {
      writeText: vi.fn(),
    },
    dialog: {
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(async () => ({ canceled: true })),
    },
    Notification: class {
      static isSupported() {
        return false;
      }
      show() {}
    },
    shell: {
      openExternal: vi.fn(),
      writeShortcutLink: vi.fn(() => true),
    },
  };
  return {
    registeredHandlers: handlers,
    sentWebContentsEvents: sentEvents,
    mockElectron: electronMock,
  };
});

vi.mock('electron', () => mockElectron);

import { registerDesktopIpcHandlers } from '../electron/ipc-handlers.js';

async function invokeIpc<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = registeredHandlers.get(channel);
  if (!handler) {
    throw new Error(`IPC channel not registered: ${channel}`);
  }
  return (await handler({}, ...args)) as T;
}

describe('M4 R3/R4/R5/R6 IPC Bridge: Structured Text, Annotations, Range Translation, Task Routing, Glossary & AI Cache', () => {
  let tmpRoot: string;
  let userDataDir: string;
  let dataDir: string;
  let originalFetch: typeof globalThis.fetch;
  let originalEnvDataDir: string | undefined;

  beforeEach(async () => {
    registeredHandlers.clear();
    sentWebContentsEvents.length = 0;
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m4-ipc-'));
    userDataDir = path.join(tmpRoot, 'userData');
    dataDir = path.join(tmpRoot, 'dataRoot');
    await fs.mkdir(userDataDir, { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });

    originalEnvDataDir = process.env.ANTI_ECONOMIC_DATA_DIR;
    process.env.ANTI_ECONOMIC_DATA_DIR = dataDir;
    originalFetch = globalThis.fetch;

    const fakeWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => {
          sentWebContentsEvents.push({ channel, payload });
        },
      },
    };

    await registerDesktopIpcHandlers({
      appUserDataDir: userDataDir,
      executableDir: null,
      getMainWindow: () => fakeWin as unknown as Electron.BrowserWindow,
    });
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    if (originalEnvDataDir === undefined) {
      delete process.env.ANTI_ECONOMIC_DATA_DIR;
    } else {
      process.env.ANTI_ECONOMIC_DATA_DIR = originalEnvDataDir;
    }
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('upgrades legacy extracted_text.json via paper:ensureStructuredText and persists annotations without touching source/*', async () => {
    const imported = await invokeIpc<{
      meta: { paper_id: string; dir_name: string; source_rel_path: string };
    }>('paper:import', {
      title: 'Legacy Paper Sample',
      chinese_title: '旧版结构升级测试文献',
      author: 'Test Author',
      year: 2024,
      sourceFile: {
        fileName: 'sample.md',
        sourceType: 'md',
        bytes: Buffer.from(
          '# 1 Introduction\n\nWe study QSBS and DID policy effects.\n\nParallel trends hold across CBSA markets.',
          'utf8'
        ),
      },
    });

    const paperId = imported.meta.paper_id;
    const paperDir = path.join(dataDir, 'papers', imported.meta.dir_name);
    const sourcePath = path.join(paperDir, imported.meta.source_rel_path);
    const sourceBefore = await fs.readFile(sourcePath);

    // Overwrite extracted_text.json with legacy schema (no layoutVersion / no paragraphs / no blocks)
    const extractedPath = path.join(paperDir, 'extracted_text.json');
    await fs.writeFile(
      extractedPath,
      JSON.stringify(
        {
          hasTextLayer: true,
          fullText: 'Legacy Paragraph One.\n\nLegacy Paragraph Two.',
          pageCount: 1,
          pages: [{ pageNumber: 1, text: 'Legacy Paragraph One.\n\nLegacy Paragraph Two.' }],
        },
        null,
        2
      ),
      'utf8'
    );

    const upgraded = await invokeIpc<{
      layoutVersion?: string;
      paragraphs?: Array<{ index: number; text: string }>;
      pages?: Array<{ blocks?: unknown[] }>;
    } | null>('paper:ensureStructuredText', paperId);

    expect(upgraded).not.toBeNull();
    expect(upgraded?.layoutVersion).toBe('2.0.0');
    expect(upgraded?.paragraphs?.length).toBeGreaterThanOrEqual(2);
    expect(upgraded?.pages?.[0]?.blocks?.length).toBeGreaterThanOrEqual(2);

    const diskExtracted = JSON.parse(await fs.readFile(extractedPath, 'utf8')) as {
      layoutVersion?: string;
    };
    expect(diskExtracted.layoutVersion).toBe('2.0.0');

    // Annotations persistence: initial read returns empty schema
    const initialAnn = await invokeIpc<PaperAnnotationsFile>('paper:getAnnotations', paperId);
    expect(initialAnn.schema_version).toBe('1.0.0');
    expect(initialAnn.paper_id).toBe(paperId);
    expect(initialAnn.items).toEqual([]);

    const savedAnn = await invokeIpc<PaperAnnotationsFile>('paper:saveAnnotations', paperId, {
      schema_version: '1.0.0',
      paper_id: paperId,
      updated_at: '2026-12-24T00:00:00.000Z',
      items: [
        {
          id: 'ann_1',
          paper_id: paperId,
          target: 'source_text',
          pageNumber: 1,
          paragraphIndex: 2,
          startOffset: 9,
          endOffset: 13,
          quote: 'QSBS',
          prefixContext: 'We study ',
          suffixContext: ' and DID policy effects.',
          color: 'butter',
          noteText: '重点税收激励条款',
          linkedNoteField: 'mechanism_or_identification',
          createdAt: '2026-12-24T00:00:00.000Z',
          updatedAt: '2026-12-24T00:00:00.000Z',
        },
      ],
    });
    expect(savedAnn.items).toHaveLength(1);

    const readBackAnn = await invokeIpc<PaperAnnotationsFile>('paper:getAnnotations', paperId);
    expect(readBackAnn.items).toHaveLength(1);
    expect(readBackAnn.items[0]?.quote).toBe('QSBS');
    expect(readBackAnn.items[0]?.color).toBe('butter');

    const bundleAfter = await invokeIpc<{ annotations?: PaperAnnotationsFile }>(
      'paper:getBundle',
      paperId
    );
    expect(bundleAfter.annotations?.items).toHaveLength(1);

    // Verify source/* remained completely untouched
    const sourceAfter = await fs.readFile(sourcePath);
    expect(Buffer.compare(sourceBefore, sourceAfter)).toBe(0);
  });

  it('routes plugin:translateRange via ai_task_routes, strips prompt echo, hits ai_cache.json with 0 repeat fetches, and supports glossary/clearCache', async () => {
    await invokeIpc('secrets:saveKey', 'key_fast', 'sk-fast-1234');
    await invokeIpc('secrets:saveKey', 'key_para', 'sk-para-5678');

    const updatedCfg = await invokeIpc<AppConfig>('config:update', {
      offline_mode: false,
      selected_ai_config_id: 'p_fast',
      ai_providers: [
        {
          id: 'p_fast',
          provider: 'openai_compatible',
          label: 'Fast Default',
          baseUrl: 'https://api.fast.test/v1',
          model: 'fast-mini',
          apiKeyRef: 'key_fast',
        },
        {
          id: 'p_para',
          provider: 'openai_compatible',
          label: 'Para Specialist',
          baseUrl: 'https://api.para.test/v1',
          model: 'para-pro-v1',
          apiKeyRef: 'key_para',
        },
      ],
      ai_task_routes: {
        selection_translate: 'p_fast',
        paragraph_translate: 'p_para',
        single_paper_feedback: 'p_para',
      },
    });
    expect(updatedCfg.ai_task_routes?.paragraph_translate).toBe('p_para');

    // Save custom glossary entry via IPC
    const glossaryAfterSave = await invokeIpc<Array<{ term_en: string; term_zh: string }>>(
      'ai:saveGlossary',
      [
        {
          term_en: 'synthetic DID',
          term_zh: '合成双重差分法',
          domain: 'econometrics',
        },
      ]
    );
    expect(glossaryAfterSave.some((g) => g.term_en === 'synthetic DID')).toBe(true);
    const fetchedGlossary = await invokeIpc<Array<{ term_en: string; term_zh: string }>>(
      'ai:getGlossary'
    );
    expect(fetchedGlossary.some((g) => g.term_en === 'DID')).toBe(true);
    expect(fetchedGlossary.some((g) => g.term_en === 'synthetic DID')).toBe(true);

    const imported = await invokeIpc<{ meta: { paper_id: string } }>('paper:import', {
      title: 'Tax Incentives and Startups',
      chinese_title: '税收激励与初创企业',
      author: 'Denes et al.',
      year: 2024,
      sourceFile: {
        fileName: 'paper.txt',
        sourceType: 'txt',
        bytes: Buffer.from(
          [
            '1 Introduction',
            '',
            'We evaluate synthetic DID using QSBS incentives for startups.',
            '',
            'Parallel trends across CBSA regions support our identification.',
          ].join('\n'),
          'utf8'
        ),
      },
    });
    const paperId = imported.meta.paper_id;

    const fetchCalls: Array<{ url: string; model: string; userPrompt: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model?: string;
        messages?: Array<{ role: string; content: string }>;
      };
      const sys = body.messages?.[0]?.content ?? '';
      const usr = body.messages?.[1]?.content ?? '';
      const model = body.model ?? '';
      fetchCalls.push({ url, model, userPrompt: usr });

      if (sys.includes('translatedText')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translatedText: '合成双重差分法结合 QSBS 评估初创企业政策效果。',
                    sourceLang: 'en',
                    plainSummary: '对比处理组与合成对照组趋势。',
                    economicsTerms: [
                      { term: '合成双重差分法', original: 'synthetic DID', explanation: '因果识别方法' },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (sys.includes('6 栏结构化笔记')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    basic_info: '本文研究税收激励对初创企业的影响。',
                    research_question: 'QSBS 政策如何影响早期融资？',
                    marginal_contribution: '首次结合微观天使投资数据识别因果效应。',
                    mechanism_or_identification: '采用合成双重差分法（synthetic DID）。',
                    key_findings: '税收优惠显著提升早期融资供给。',
                    critical_thinking: '外部有效性有待跨周期验证。',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Paragraph translation response intentionally containing prompt echo artifacts
      const segMatch = /segment:\s*第\s*(\d+)/.exec(usr);
      const pNum = segMatch?.[1] ?? '1';
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  '```markdown',
                  '论文：Tax Incentives and Startups',
                  `目标语言：zh-CN（第 ${pNum} / 3 段）`,
                  `<translation>第${pNum}段干净中文译文。</translation>`,
                  '```',
                ].join('\n'),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    // 1. First range translation [1, 2] -> routes to p_para ('para-pro-v1'), 2 fetch calls
    const rangeRes1 = await invokeIpc<{
      model: string;
      active_range?: { startParagraph: number; endParagraph: number } | null;
      full_translated_text: string;
      paragraph_translations?: Record<number, { translated: string }>;
    }>('plugin:translateRange', paperId, {
      startParagraph: 1,
      endParagraph: 2,
      targetLang: 'zh-CN',
      style: 'academic',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchCalls[0]?.url).toContain('api.para.test');
    expect(fetchCalls[0]?.model).toBe('para-pro-v1');
    expect(fetchCalls[1]?.userPrompt).toContain('synthetic DID=合成双重差分法');
    expect(rangeRes1.model).toBe('para-pro-v1');
    expect(rangeRes1.active_range).toEqual({ startParagraph: 1, endParagraph: 2 });
    expect(rangeRes1.full_translated_text).toBe('第1段干净中文译文。\n\n第2段干净中文译文。');
    expect(rangeRes1.full_translated_text).not.toContain('论文：');
    expect(rangeRes1.full_translated_text).not.toContain('目标语言：');
    expect(rangeRes1.full_translated_text).not.toContain('<translation>');

    // Streaming progress events emitted
    const progressEvents = sentWebContentsEvents.filter(
      (e) => e.channel === 'plugin:translationProgress'
    );
    expect(progressEvents).toHaveLength(2);

    // 2. Second identical range call -> 0 fetch calls
    const rangeRes2 = await invokeIpc<typeof rangeRes1>('plugin:translateRange', paperId, {
      startParagraph: 1,
      endParagraph: 2,
      targetLang: 'zh-CN',
      style: 'academic',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rangeRes2.full_translated_text).toBe('第1段干净中文译文。\n\n第2段干净中文译文。');

    // 3. Even after deleting paper's translation_zh.json, ai_cache.json on disk still serves 0-fetch repeat!
    await invokeIpc('plugin:deletePaperTranslation', paperId);
    const rangeResFromAiCache = await invokeIpc<typeof rangeRes1>('plugin:translateRange', paperId, {
      startParagraph: 1,
      endParagraph: 2,
      targetLang: 'zh-CN',
      style: 'academic',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(rangeResFromAiCache.full_translated_text).toBe('第1段干净中文译文。\n\n第2段干净中文译文。');

    // Verify ai_cache.json persisted on disk
    const aiCachePath = path.join(dataDir, 'ai_cache.json');
    const aiCacheDisk = JSON.parse(await fs.readFile(aiCachePath, 'utf8')) as AiCacheFile;
    expect(aiCacheDisk.entries.length).toBeGreaterThanOrEqual(2);

    // 4. Selection translation routes to p_fast ('fast-mini') and caches in ai_cache.json
    const callsBeforeSel = fetchMock.mock.calls.length;
    const sel1 = await invokeIpc<{ translatedText: string; providerName: string }>(
      'plugin:translateSelection',
      'We apply synthetic DID here.',
      'zh-CN',
      'academic'
    );
    expect(sel1.providerName).toContain('fast-mini');
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeSel + 1);
    expect(fetchCalls[fetchCalls.length - 1]?.url).toContain('api.fast.test');

    const sel2 = await invokeIpc<{ translatedText: string }>(
      'plugin:translateSelection',
      'We apply synthetic DID here.',
      'zh-CN',
      'academic'
    );
    expect(sel2.translatedText).toBe(sel1.translatedText);
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeSel + 1);

    // 5. Single paper feedback routes to p_para, caches on repeat, and forceRefresh bypasses cache
    const callsBeforeFb = fetchMock.mock.calls.length;
    const fb1 = await invokeIpc<{ columns: { basic_info: string }; model_label: string }>(
      'ai:generateSingleFeedback',
      paperId
    );
    expect(fb1.model_label).toContain('para-pro-v1');
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeFb + 1);

    const fb2 = await invokeIpc<{ columns: { basic_info: string } }>(
      'ai:generateSingleFeedback',
      paperId
    );
    expect(fb2.columns.basic_info).toBe(fb1.columns.basic_info);
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeFb + 1);

    await invokeIpc('ai:generateSingleFeedback', paperId, undefined, { forceRefresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(callsBeforeFb + 2);

    // 6. ai:clearCache clears ai_cache.json so subsequent calls invoke fetch again
    await invokeIpc('ai:clearCache');
    const aiCacheCleared = JSON.parse(await fs.readFile(aiCachePath, 'utf8')) as AiCacheFile;
    expect(aiCacheCleared.entries).toHaveLength(0);

    const callsAfterClear = fetchMock.mock.calls.length;
    await invokeIpc('plugin:translateSelection', 'We apply synthetic DID here.', 'zh-CN', 'academic');
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterClear + 1);
  });

  it('routes single-page translation and analysis handlers (clusters & period review), rejects invalid range, and invalidates cache on note/stat updates', async () => {
    await invokeIpc('secrets:saveKey', 'key_default', 'sk-def-1111');
    await invokeIpc('secrets:saveKey', 'key_analyst', 'sk-ana-2222');

    await invokeIpc('config:update', {
      offline_mode: false,
      selected_ai_config_id: 'p_def',
      ai_providers: [
        {
          id: 'p_def',
          provider: 'openai_compatible',
          label: 'Default Fast',
          baseUrl: 'https://api.def.test/v1',
          model: 'def-mini',
          apiKeyRef: 'key_default',
        },
        {
          id: 'p_ana',
          provider: 'openai_compatible',
          label: 'Deep Analyst',
          baseUrl: 'https://api.analyst.test/v1',
          model: 'analyst-pro',
          apiKeyRef: 'key_analyst',
        },
      ],
      ai_task_routes: {
        paragraph_translate: 'p_def',
        knowledge_clusters: 'p_ana',
        period_review: 'p_ana',
      },
    });

    const imported = await invokeIpc<{ meta: { paper_id: string } }>('paper:import', {
      title: 'Empirical Identification Study',
      author: 'Card & Krueger',
      year: 1994,
      tags: ['DID'],
      sourceFile: {
        fileName: 'card.txt',
        sourceType: 'txt',
        bytes: Buffer.from('Paragraph one.\n\nParagraph two.', 'utf8'),
      },
    });
    const paperId = imported.meta.paper_id;

    // Invalid range rejects with RangeError
    await expect(
      invokeIpc('plugin:translateRange', paperId, { startParagraph: 3, endParagraph: 1 })
    ).rejects.toThrow();

    const calls: Array<{ url: string; model: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model?: string;
        messages?: Array<{ content: string }>;
      };
      const sys = body.messages?.[0]?.content ?? '';
      calls.push({ url, model: body.model ?? '' });

      if (sys.includes('聚类专家')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    clusters: [
                      {
                        cluster_id: 'c_did',
                        name: 'DID 识别专题',
                        methodology_or_subfield: 'DID',
                        paper_ids: [paperId],
                        commonalities: ['自然实验'],
                        divergences: ['样本差异'],
                        synthesis: 'DID 识别策略综述。',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (sys.includes('客观学术成长分析师')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    markdown_commentary: '本周期聚焦实证识别方法，节奏稳定。',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '单页干净译文。' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    // 1. Single-page translation routes to p_def and hits ai_cache.json on repeat
    await invokeIpc('plugin:translateSinglePage', {
      paperId,
      pageNumber: 1,
      pageText: 'Paragraph one.',
    });
    await invokeIpc('plugin:translateSinglePage', {
      paperId,
      pageNumber: 1,
      pageText: 'Paragraph one.',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0]?.model).toBe('def-mini');

    // 2. Knowledge clusters routes to p_ana, hits cache, then invalidates when user notes update
    const kc1 = await invokeIpc<{ model_label: string }>('ai:generateKnowledgeClusters');
    expect(kc1.model_label).toContain('analyst-pro');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await invokeIpc('ai:generateKnowledgeClusters');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const bundle = await invokeIpc<{ notesUser: Record<string, unknown> }>('paper:getBundle', paperId);
    await invokeIpc('paper:saveNotes', paperId, {
      ...bundle.notesUser,
      basic_info: '新增笔记内容使输入指纹变化',
    });
    await invokeIpc('ai:generateKnowledgeClusters');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 3. Period review routes to p_ana, hits cache, and respects forceRefresh
    const pr1 = await invokeIpc<{ model_label: string }>(
      'ai:generatePeriodReview',
      'weekly',
      '2026-12-24T00:00:00.000Z'
    );
    expect(pr1.model_label).toContain('analyst-pro');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await invokeIpc('ai:generatePeriodReview', 'weekly', '2026-12-24T00:00:00.000Z');
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await invokeIpc(
      'ai:generatePeriodReview',
      'weekly',
      '2026-12-24T00:00:00.000Z',
      undefined,
      { forceRefresh: true }
    );
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
