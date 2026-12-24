// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildFallbackClipboardPrompt,
  CORE_NOTE_FIELD_KEYS,
  createEmptyUserNotes,
  ECONOMICS_PRESET_DATA,
  computePeriodStats,
  parseFallbackSinglePaperFeedback,
  syncOpenQuestionsFromCriticalThinking,
  type AiRefNotes,
  type PaperBundle,
  type ReportPeriodType,
  type TranslatorPlugin,
} from '@anti-economic/core';
import { bootstrapUserData, type FsStorageAdapter } from '@anti-economic/storage-node';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMinimalPdfBuffer } from '../../../packages/core/tests/fixtures/minimal-pdf-builder.js';
import { App } from '../src/App.js';
import {
  OFFLINE_PDFJS_CONFIG,
  PaperReader,
  renderMarkdownWithKatex,
  type PdfJsModuleLike,
} from '../src/components/PaperReader.js';
import { SplitPane } from '../src/components/SplitPane.js';
import { SevenColumnNotes } from '../src/components/SevenColumnNotes.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type {
  AntiEconomicDesktopApi,
  AppBootstrapPayload,
  PickedPaperFileResult,
} from '../src/types/ipc.js';

interface TestApiHooks {
  pickPaperFileImpl?: () => Promise<PickedPaperFileResult>;
  openSafeExternalSpy?: (url: string) => void;
  writeClipboardTextSpy?: (text: string) => void;
  generateSingleFeedbackImpl?: (paperId: string) => Promise<AiRefNotes>;
  onRegisterFlush?: (fn: () => Promise<void> | void) => void;
}

function createRealBackedWorkbenchApi(
  adapter: FsStorageAdapter,
  hooks: TestApiHooks = {}
): AntiEconomicDesktopApi {
  const flushListeners = new Set<() => Promise<void> | void>();

  const getState = async () => {
    const [config, plan, papers, rollingReports] = await Promise.all([
      adapter.readAppConfig(),
      adapter.readReadingPlan(),
      adapter.listPapers(),
      adapter.listRollingBatchReports(),
    ]);
    return {
      dataRoot: adapter.getDataRoot(),
      dataDirMode: 'custom' as const,
      config,
      plan,
      papers,
      rollingReports,
      customIconDataUrl: null,
    };
  };

  const unused = () => {
    throw new Error('Not invoked in M4 test');
  };

  return {
    bootstrap: async (): Promise<AppBootstrapPayload> => {
      const state = await getState();
      return {
        ...state,
        presetsMeta: ECONOMICS_PRESET_DATA.meta,
        readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
        noteTemplate: ECONOMICS_PRESET_DATA.note_template,
        paperSources: ECONOMICS_PRESET_DATA.paper_sources,
        freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
      };
    },
    getAppState: getState,
    updateAppConfig: async (patch) => {
      const curr = await adapter.readAppConfig();
      await adapter.writeAppConfig({ ...curr, ...patch });
      return adapter.readAppConfig();
    },
    updateReadingPlan: async (plan) => {
      await adapter.writeReadingPlan(plan);
      return adapter.readReadingPlan();
    },
    saveApiKey: async (keyRef) => ({ keyRef, mask: '****' }),
    deleteApiKey: async () => undefined,
    getApiKeyMasks: async () => ({}),
    listPapers: () => adapter.listPapers(),
    rebuildLibraryIndex: async () => (await adapter.rebuildLibraryIndex()).papers,
    getPaperBundle: (paperId) => adapter.getPaperBundle(paperId),
    markPaperOpened: (paperId) => adapter.markPaperOpened(paperId),
    importPaper: (input) => adapter.importPaper(input),
    attachSourceToPaper: (paperId, source) => adapter.attachSourceToPaper(paperId, source),
    readPaperSourceBytes: (paperId) => adapter.readPaperSourceBytes(paperId),
    savePaperMeta: (paperId, meta) => adapter.savePaperMeta(paperId, meta),
    saveUserNotes: (paperId, notes) => adapter.saveUserNotes(paperId, notes),
    saveAiRefNotes: (paperId, aiRef) => adapter.saveAiRefNotes(paperId, aiRef),
    appendReadingSessions: (paperId, newSessions, stepIncrements) =>
      adapter.appendReadingSessions(paperId, newSessions, stepIncrements),
    saveSessionsFile: (paperId, sessionsFile) => adapter.saveSessionsFile(paperId, sessionsFile),
    testAiConnection: unused,
    listOllamaModels: unused,
    generateSinglePaperFeedback: async (paperId) => {
      if (hooks.generateSingleFeedbackImpl) {
        const res = await hooks.generateSingleFeedbackImpl(paperId);
        return adapter.saveAiRefNotes(paperId, res);
      }
      throw new Error('[OFFLINE_MODE_BLOCKED] 当前处于纯离线模式，请使用提示词兜底功能。');
    },
    generateRollingBatchReport: unused,
    generateKnowledgeClusters: unused,
    generatePeriodReview: unused,
    buildFallbackPrompt: async (task) => {
      if (task.kind !== 'single_paper_feedback') {
        throw new Error('Only single_paper_feedback expected in M4');
      }
      const bundle = await adapter.getPaperBundle(task.paperId);
      return buildFallbackClipboardPrompt({
        kind: 'single_paper_feedback',
        input: {
          paper: bundle.meta,
          fullText: bundle.extractedText?.fullText || bundle.meta.reason || '',
        },
      });
    },
    parseFallbackResponse: async (task, rawText) => {
      if (task.kind !== 'single_paper_feedback') {
        throw new Error('Only single_paper_feedback expected in M4');
      }
      const parsed = parseFallbackSinglePaperFeedback(rawText, task.paperId);
      const saved = await adapter.saveAiRefNotes(task.paperId, parsed);
      return { kind: 'single_paper_feedback', aiRef: saved };
    },
    listRollingBatchReports: () => adapter.listRollingBatchReports(),
    readKnowledgeClusters: async () => null,
    saveKnowledgeClusters: async (s) => s,
    listPeriodReports: async () => [],
    savePeriodReport: async (r) => r,
    computePeriodStats: async (periodType: ReportPeriodType, refIso?: string) => {
      const items = await adapter.listPapers();
      const bundles = await Promise.all(items.map((i) => adapter.getPaperBundle(i.paper_id)));
      return computePeriodStats(
        items.map((item, idx) => ({
          paper_id: item.paper_id,
          title: item.title,
          chinese_title: item.chinese_title,
          tags: item.tags,
          is_read: item.is_read,
          first_completed_at: item.first_completed_at,
          total_minutes: item.total_minutes,
          sessions: bundles[idx]?.sessions.sessions ?? [],
        })),
        periodType,
        refIso ? new Date(refIso) : new Date()
      );
    },
    listAllPaperBundles: async (): Promise<PaperBundle[]> => {
      const items = await adapter.listPapers();
      return Promise.all(items.map((i) => adapter.getPaperBundle(i.paper_id)));
    },
    pickAndMigrateDataDir: async () => ({ canceled: true }),
    pickAndSetCustomIcon: async () => ({
      canceled: true,
      customIconDataUrl: null,
      config: await adapter.readAppConfig(),
    }),
    resetCustomIcon: async () => ({
      canceled: false,
      customIconDataUrl: null,
      config: await adapter.readAppConfig(),
    }),
    pickPaperFile: hooks.pickPaperFileImpl ?? (async () => ({ canceled: true })),
    getPathForFile: () => '',
    writeClipboardText: async (text) => {
      hooks.writeClipboardTextSpy?.(text);
    },
    openSafeExternal: async (url) => {
      hooks.openSafeExternalSpy?.(url);
    },
    showNotification: async () => undefined,
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
      friendShareReady: true,
      registeredTranslators: [],
    }),
    exportSanitizedNotePackage: unused,
    onBeforeQuitFlush: (handler) => {
      flushListeners.add(handler);
      hooks.onRegisterFlush?.(handler);
      return () => {
        flushListeners.delete(handler);
      };
    },
  };
}

describe('M4 Workbench: SplitPane, Offline Reader, Timer, Blindfold, 7-Column Notes & Anti-Spoiler AI', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m4-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
    setDesktopApiForTesting(createRealBackedWorkbenchApi(adapter));
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('supports drag & keyboard resizing within 25%-75% bounds and mobile tab switching in SplitPane', () => {
    render(<SplitPane left={<div>LEFT_PANE</div>} right={<div>RIGHT_PANE</div>} />);

    const resizer = screen.getByTestId('split-pane-resizer');
    const container = resizer.parentElement!;
    Object.defineProperty(container, 'getBoundingClientRect', {
      value: () => ({ left: 0, width: 1000, top: 0, height: 600, right: 1000, bottom: 600 }),
    });

    expect(resizer).toHaveAttribute('aria-valuenow', '50');

    // Drag to 10% -> clamped to 25%
    fireEvent.mouseDown(resizer, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 100 });
    fireEvent.mouseUp(window);
    expect(resizer).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByTestId('split-pane-left')).toHaveStyle({ width: '25%' });

    // Drag to 90% -> clamped to 75%
    fireEvent.mouseDown(resizer, { clientX: 250 });
    fireEvent.mouseMove(window, { clientX: 900 });
    fireEvent.mouseUp(window);
    expect(resizer).toHaveAttribute('aria-valuenow', '75');

    // Keyboard micro-adjustments
    fireEvent.keyDown(resizer, { key: 'ArrowLeft' });
    expect(resizer).toHaveAttribute('aria-valuenow', '73');
    fireEvent.keyDown(resizer, { key: 'Home' });
    expect(resizer).toHaveAttribute('aria-valuenow', '25');

    // Narrow-screen tab switch
    fireEvent.click(screen.getByTestId('split-mobile-tab-right'));
    expect(screen.getByTestId('split-mobile-tab-right')).toHaveAttribute('aria-selected', 'true');
  });

  it('renders preset empty-source state, attaches Ye Tan 1998 MD with KaTeX & XSS sanitization, and verifies TranslatorPlugin extension', async () => {
    const externalSpy = vi.fn();
    const copySpy = vi.fn();
    const yeTanFixturePath = path.resolve(
      __dirname,
      '../../../packages/core/tests/fixtures/ye_tan_1998.md'
    );

    setDesktopApiForTesting(
      createRealBackedWorkbenchApi(adapter, {
        openSafeExternalSpy: externalSpy,
        writeClipboardTextSpy: copySpy,
        pickPaperFileImpl: async () => ({
          canceled: false,
          filePath: yeTanFixturePath,
          fileName: 'ye_tan_1998.md',
          sourceType: 'md',
        }),
      })
    );

    render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');
    await screen.findByTestId('five-step-timer-bar');

    // Initial fallback selects Radford 1945 (p001), which has no source file yet
    const emptyCard = await screen.findByTestId('reader-empty-source-card');
    expect(emptyCard).toHaveTextContent('尚无本地原文');
    expect(emptyCard).toHaveTextContent('战俘营里的经济组织');
    expect(emptyCard).toHaveTextContent('学校图书馆 JSTOR');

    // Click an official source link -> calls openSafeExternal
    const aeaBtn = within(emptyCard).getByRole('button', { name: /AEA（美国经济学会）官网/ });
    fireEvent.click(aeaBtn);
    expect(externalSpy).toHaveBeenCalledWith('https://www.aeaweb.org');

    // Import Ye Tan 1998 MD directly inside reader empty state
    fireEvent.click(screen.getByTestId('reader-import-source-btn'));

    const mdArticle = await screen.findByTestId('markdown-reader-content');
    expect(mdArticle).toHaveTextContent('“中国经济学”寻根');
    expect(mdArticle).toHaveTextContent('叶坦');

    // Also test KaTeX math rendering & XSS sanitization directly
    const html = renderMarkdownWithKatex(
      '# 测试标题\n\n行内公式 $Y = C + I$ 与块级公式：\n\n$$\\alpha + \\beta = 1$$\n\n<script>window.__xss=1</script><img src="x" onerror="alert(1)" />'
    );
    expect(html).toContain('katex');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror');

    // Test selection floating toolbar & TranslatorPlugin extension point
    const bundle = await adapter.getPaperBundle('p001');
    const mockTranslator: TranslatorPlugin = {
      id: 'mock-dict',
      name: '经济学词典',
      translateSelection: async (text) => ({
        translatedText: `【释义】${text}`,
        targetLang: 'zh-CN',
        providerName: '经济学词典',
      }),
    };
    cleanup();
    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={await fs.readFile(yeTanFixturePath)}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        translatorPlugin={mockTranslator}
      />
    );
    const readerProse = await screen.findByTestId('markdown-reader-content');
    const selectionStub = {
      toString: () => 'Political Economy',
      anchorNode: readerProse,
    } as unknown as Selection;
    const getSelSpy = vi.spyOn(window, 'getSelection').mockReturnValue(selectionStub);

    fireEvent.mouseUp(readerProse);
    const pop = await screen.findByTestId('selection-popover-bar');
    fireEvent.click(within(pop).getByTestId('selection-copy-btn'));
    expect(copySpy).toHaveBeenCalledWith('Political Economy');

    fireEvent.click(within(pop).getByTestId('selection-translate-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('selection-translate-result')).toHaveTextContent(
        '[经济学词典] 【释义】Political Economy'
      );
    });
    getSelSpy.mockRestore();
  });

  it('configures pdfjs-dist strictly with local offline ./pdfjs/* paths, zero external network URLs, page nav, and scan warning', async () => {
    const pdfBytes = buildMinimalPdfBuffer([
      { lines: ['Page 1 Economic Theory'] },
      { lines: ['Page 2 Empirical Results'] },
    ]);
    const imported = await adapter.importPaper({
      title: 'Two Page Sample PDF',
      author: 'Test Author',
      year: 2026,
      sourceFile: {
        fileName: 'sample.pdf',
        sourceType: 'pdf',
        bytes: pdfBytes,
      },
    });
    const scannedBundle: PaperBundle = {
      ...imported,
      extractedText: {
        hasTextLayer: false,
        fullText: '',
        pageCount: 2,
        warning: '未检测到可选中文本层，该 PDF 可能为纯扫描件图片。',
      },
    };

    const getDocSpy = vi.fn((params: Record<string, unknown>) => ({
      promise: Promise.resolve({
        numPages: 2,
        getPage: async (pageNum: number) => ({
          getViewport: () => ({ width: 612, height: 792 }),
          render: () => ({ promise: Promise.resolve() }),
          getTextContent: async () => ({
            items: [{ str: `Rendered page ${pageNum} content` }],
          }),
        }),
        destroy: async () => undefined,
      }),
    }));

    const fakePdfJs: PdfJsModuleLike = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: getDocSpy,
    };

    render(
      <PaperReader
        bundle={scannedBundle}
        sourceBytes={pdfBytes}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        pdfJsLoader={async () => fakePdfJs}
      />
    );

    // Scanned PDF warning visible
    expect(await screen.findByTestId('pdf-scan-warning')).toHaveTextContent('扫描件提示');

    await waitFor(() => {
      expect(getDocSpy).toHaveBeenCalledTimes(1);
    });

    // Strict offline local asset assertions (zero CDN / http URLs)
    expect(fakePdfJs.GlobalWorkerOptions.workerSrc).toBe('./pdfjs/pdf.worker.min.mjs');
    expect(OFFLINE_PDFJS_CONFIG.workerSrc).toBe('./pdfjs/pdf.worker.min.mjs');
    const docOpts = getDocSpy.mock.calls[0]![0];
    expect(docOpts.cMapUrl).toBe('./pdfjs/cmaps/');
    expect(docOpts.cMapPacked).toBe(true);
    expect(docOpts.standardFontDataUrl).toBe('./pdfjs/standard_fonts/');
    expect(docOpts.useWorkerFetch).toBe(false);
    expect(JSON.stringify(docOpts)).not.toMatch(/https?:\/\//i);

    // Page navigation & zoom controls
    expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 1 / 2 页');
    fireEvent.click(screen.getByTestId('pdf-next-page'));
    await waitFor(() => {
      expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 2 / 2 页');
    });
    fireEvent.click(screen.getByTestId('pdf-prev-page'));
    await waitFor(() => {
      expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 1 / 2 页');
    });

    expect(screen.getByTestId('pdf-zoom-indicator')).toHaveTextContent('100%');
    fireEvent.click(screen.getByTestId('pdf-zoom-in'));
    expect(screen.getByTestId('pdf-zoom-indicator')).toHaveTextContent('115%');
  });

  it('completes full M4 reading loop: 5-step timer + before-quit flush + manual session edit + step-5 blindfold + 7-col auto-save -> Overview +1 + anti-spoiler AI + ? bank preservation', async () => {
    const yeTanBytes = new Uint8Array(
      await fs.readFile(
        path.resolve(__dirname, '../../../packages/core/tests/fixtures/ye_tan_1998.md')
      )
    );
    await adapter.attachSourceToPaper('p001', {
      fileName: 'ye_tan_1998.md',
      sourceType: 'md',
      bytes: yeTanBytes,
    });

    let registeredQuitFlush: (() => Promise<void> | void) | null = null;
    setDesktopApiForTesting(
      createRealBackedWorkbenchApi(adapter, {
        onRegisterFlush: (fn) => {
          registeredQuitFlush = fn;
        },
      })
    );

    render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');
    await screen.findByTestId('five-step-timer-bar');

    // 1. Five-step timer bar: verify default [5, 18, 12, 25, 15] & start/stop recording
    expect(screen.getByTestId('step-pill-1')).toHaveTextContent('5m');
    expect(screen.getByTestId('step-pill-2')).toHaveTextContent('18m');
    expect(screen.getByTestId('step-pill-3')).toHaveTextContent('12m');
    expect(screen.getByTestId('step-pill-4')).toHaveTextContent('25m');
    expect(screen.getByTestId('step-pill-5')).toHaveTextContent('15m');

    fireEvent.click(screen.getByTestId('timer-start-btn'));
    expect(screen.getByTestId('timer-pause-btn')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('timer-stop-btn'));

    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions).toHaveLength(1);
      expect(b.sessions.sessions[0]!.formatted).toMatch(
        /^\d{2}:\d{2}-\d{2}:\d{2}, \d{4}\/\d{2}\/\d{2}$/
      );
    });

    // 2. Manual session add + validation + edit
    fireEvent.click(screen.getByTestId('toggle-sessions-history-btn'));
    const manualInput = screen.getByTestId('manual-session-input');
    fireEvent.change(manualInput, { target: { value: '22:00-21:00, 2026/12/23' } });
    fireEvent.click(screen.getByTestId('manual-session-submit-btn'));
    expect(await screen.findByTestId('session-form-error')).toBeInTheDocument();

    fireEvent.change(manualInput, { target: { value: '20:15-20:42, 2026/12/23' } });
    fireEvent.click(screen.getByTestId('manual-session-submit-btn'));

    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions).toHaveLength(2);
      expect(b.sessions.sessions[1]!.duration_seconds).toBe(27 * 60);
    });

    const bAfterManual = await adapter.getPaperBundle('p001');
    const manualId = bAfterManual.sessions.sessions[1]!.id;
    fireEvent.click(screen.getByTestId(`edit-session-btn-${manualId}`));
    fireEvent.change(screen.getByTestId('edit-session-input'), {
      target: { value: '20:15-20:50, 2026/12/23' },
    });
    fireEvent.click(screen.getByTestId('save-edit-session-btn'));

    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions[1]!.duration_seconds).toBe(35 * 60);
    });

    // 3. Switch to Step 5 -> activates blindfold overlay, peek & reclose work
    fireEvent.click(screen.getByTestId('step-pill-5'));
    expect(await screen.findByTestId('reader-blindfold-overlay')).toHaveTextContent(
      '合上原文，用自己的话默写核心逻辑'
    );
    fireEvent.click(screen.getByTestId('peek-source-btn'));
    expect(screen.queryByTestId('reader-blindfold-overlay')).not.toBeInTheDocument();
    expect(screen.getByTestId('reader-peek-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reclose-source-btn'));
    expect(screen.getByTestId('reader-blindfold-overlay')).toBeInTheDocument();

    // Verify before-quit flush records active session
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    expect(registeredQuitFlush).not.toBeNull();
    await act(async () => {
      await registeredQuitFlush?.();
    });
    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions.length).toBeGreaterThanOrEqual(3);
    });

    // 4. Fill 7-column notes: 4 core (1 key-core) + "无其他补充" -> 5/7 unread -> add 2nd key-core -> 6/7 已读 -> add 6th with ? -> 7/7 已读
    const fourFields: Array<[string, string]> = [
      ['basic_info', 'Radford (1945), Economica — 战俘营香烟货币与自发市场秩序'],
      ['research_question', '在无中央权威与法币条件下，交换媒介和价格体系如何自发形成？'],
      ['marginal_contribution', '用真实战俘营田野观察生动验证货币起源与价格管制失灵'],
      ['mechanism_or_identification', '自然观察法：对比香烟供给冲击前后的通胀与通缩过程'],
    ];
    for (const [key, val] of fourFields) {
      fireEvent.change(screen.getByTestId(`note-textarea-${key}`), { target: { value: val } });
      fireEvent.blur(screen.getByTestId(`note-textarea-${key}`));
    }
    fireEvent.click(screen.getByTestId('no-other-supplement-checkbox'));

    await waitFor(() => {
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent(
        '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
      );
      expect(screen.getByTestId('paper-unread-badge')).toBeInTheDocument();
    });

    // Fill key_findings (2nd key-core) -> completes paper (6/7 已读)
    fireEvent.change(screen.getByTestId('note-textarea-key_findings'), {
      target: { value: '香烟因可分、便携、同质演变为一般等价物；限价导致黑市与配给扭曲' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-key_findings'));

    await waitFor(() => {
      expect(screen.getByTestId('paper-read-badge')).toHaveTextContent('已读达成');
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent('6/7 栏已完成（已达标 · 已读）');
    });

    // Insert ? question mark & fill 6th column -> 7/7 已读
    fireEvent.click(screen.getByTestId('insert-question-mark-btn'));
    fireEvent.change(screen.getByTestId('note-textarea-critical_thinking'), {
      target: { value: '? 香烟消费品与货币双重属性如何影响货币流通速度？' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-critical_thinking'));

    await waitFor(() => {
      expect(screen.getByTestId('paper-read-badge')).toHaveTextContent('已读达成');
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent('7/7 栏已完成（已读）');
    });

    // 5. Question bank drawer: mark resolved, then edit 6th column adding another ? -> resolved preserved!
    fireEvent.click(screen.getByTestId('open-question-drawer-btn'));
    const drawer = await screen.findByTestId('question-bank-drawer');
    const firstCheckbox = within(drawer).getByRole('checkbox');
    expect(firstCheckbox).not.toBeChecked();
    fireEvent.click(firstCheckbox);
    await waitFor(() => {
      expect(firstCheckbox).toBeChecked();
    });
    fireEvent.click(screen.getByTestId('close-question-drawer-btn'));

    fireEvent.change(screen.getByTestId('note-textarea-critical_thinking'), {
      target: {
        value:
          '? 香烟消费品与货币双重属性如何影响货币流通速度？\n? 与现代法定数字货币有何制度差异？',
      },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-critical_thinking'));

    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.notesUser.open_questions).toHaveLength(2);
      const firstQ = b.notesUser.open_questions.find((q) =>
        q.text.includes('双重属性')
      );
      expect(firstQ?.resolved).toBe(true);
    });

    // 6. Offline AI generation triggers fallback prompt modal -> paste JSON -> anti-spoiler lock/unlock/relock
    fireEvent.click(screen.getByTestId('generate-ai-feedback-btn'));
    expect(await screen.findByTestId('ai-feedback-banner')).toHaveTextContent('离线模式');

    fireEvent.click(screen.getByTestId('open-ai-fallback-btn'));
    const modal = await screen.findByTestId('ai-fallback-modal');
    await waitFor(() => {
      expect(within(modal).getByLabelText('待复制提示词')).not.toHaveValue('正在生成提示词...');
    });

    const fallbackJson = JSON.stringify({
      basic_info: 'AI 参照：Radford (1945) 经典田野观察',
      research_question: 'AI 参照：无政府状态下的货币演进',
      marginal_contribution: 'AI 参照：实物货币自发形成案例',
      mechanism_or_identification: 'AI 参照：供给外生冲击与价格波动',
      key_findings: 'AI 参照：限价引发短缺与黑市',
      critical_thinking: 'AI 参照：战俘营封闭环境的外推边界',
    });
    fireEvent.change(screen.getByTestId('fallback-response-textarea'), {
      target: { value: fallbackJson },
    });
    fireEvent.click(screen.getByTestId('parse-fallback-response-btn'));

    await waitFor(() => {
      expect(screen.queryByTestId('ai-fallback-modal')).not.toBeInTheDocument();
    });

    // Initially locked despite AI ref existing
    expect(screen.queryByTestId('ai-ref-content-basic_info')).not.toBeInTheDocument();
    expect(screen.getByTestId('unlock-ai-btn-basic_info')).toBeEnabled();

    // Unlock basic_info
    fireEvent.click(screen.getByTestId('unlock-ai-btn-basic_info'));
    expect(await screen.findByTestId('ai-ref-content-basic_info')).toHaveTextContent(
      'AI 参照：Radford (1945) 经典田野观察'
    );

    // Clear user's basic_info -> automatically re-locks to prevent spoiler!
    fireEvent.change(screen.getByTestId('note-textarea-basic_info'), { target: { value: '' } });
    fireEvent.blur(screen.getByTestId('note-textarea-basic_info'));
    await waitFor(() => {
      expect(screen.queryByTestId('ai-ref-content-basic_info')).not.toBeInTheDocument();
      expect(screen.getByTestId('unlock-ai-btn-basic_info')).toBeDisabled();
    });

    // Refill basic_info so paper returns to "已读" state, then navigate back to Overview and verify Read count = 1
    fireEvent.change(screen.getByTestId('note-textarea-basic_info'), {
      target: { value: 'Radford (1945), Economica — 战俘营香烟货币' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-basic_info'));
    await waitFor(() => {
      expect(screen.getByTestId('paper-read-badge')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('workbench-back-overview-btn'));
    await screen.findByTestId('overview-page');
    await waitFor(() => {
      expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('1');
      expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('9');
    });
  });

  it('supports debounced auto-save, unmount timer flush, online AI feedback, TXT rendering, and all-library QuestionBankDrawer scope', async () => {
    const txtBytes = new TextEncoder().encode('经济学经典随笔原文 TXT 内容\n第二行测试');
    await adapter.attachSourceToPaper('p002', {
      fileName: 'hayek_1945.txt',
      sourceType: 'txt',
      bytes: txtBytes,
    });

    const p1Notes = createEmptyUserNotes();
    p1Notes.critical_thinking = '? Radford 原文中的香烟汇率为何波动？';
    p1Notes.open_questions = syncOpenQuestionsFromCriticalThinking(p1Notes.critical_thinking, []);
    await adapter.saveUserNotes('p001', p1Notes);

    setDesktopApiForTesting(
      createRealBackedWorkbenchApi(adapter, {
        generateSingleFeedbackImpl: async (paperId) => ({
          paper_id: paperId,
          generated_at: new Date().toISOString(),
          model_label: 'DeepSeek-Chat',
          columns: {
            basic_info: '在线 AI：Hayek (1945), AER',
            research_question: '在线 AI：分散知识如何协调？',
            marginal_contribution: '在线 AI：价格体系作为信息机制',
            mechanism_or_identification: '在线 AI：局部知识与价格信号',
            key_findings: '在线 AI：分权市场优于集中计划',
            critical_thinking: '在线 AI：现实中的价格粘性与外部性边界',
          },
          unlocked_fields: {
            basic_info: false,
            research_question: false,
            marginal_contribution: false,
            mechanism_or_identification: false,
            key_findings: false,
            critical_thinking: false,
          },
        }),
      })
    );

    render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');
    await screen.findByTestId('five-step-timer-bar');

    // Switch to p002 (TXT source)
    fireEvent.change(screen.getByTestId('workbench-paper-select'), {
      target: { value: 'p002' },
    });
    expect(await screen.findByTestId('txt-reader-content')).toHaveTextContent(
      '经济学经典随笔原文 TXT 内容'
    );

    // Debounced auto-save without blur (400ms)
    fireEvent.change(screen.getByTestId('note-textarea-basic_info'), {
      target: { value: 'Hayek (1945), AER — 价格体系传递分散知识' },
    });
    await waitFor(
      async () => {
        const b = await adapter.getPaperBundle('p002');
        expect(b.notesUser.basic_info).toBe('Hayek (1945), AER — 价格体系传递分散知识');
      },
      { timeout: 2000 }
    );

    // Online AI generation & anti-spoiler unlock
    fireEvent.click(screen.getByTestId('generate-ai-feedback-btn'));
    expect(await screen.findByTestId('ai-feedback-banner')).toHaveTextContent('DeepSeek-Chat');
    fireEvent.click(screen.getByTestId('unlock-ai-btn-basic_info'));
    expect(await screen.findByTestId('ai-ref-content-basic_info')).toHaveTextContent(
      '在线 AI：Hayek (1945), AER'
    );

    // QuestionBankDrawer all-library scope shows p001's question & persists resolved toggle
    fireEvent.click(screen.getByTestId('open-question-drawer-btn'));
    await screen.findByTestId('question-bank-drawer');
    fireEvent.click(screen.getByTestId('drawer-scope-all'));
    const allCheckbox = await within(screen.getByTestId('question-drawer-list')).findByRole(
      'checkbox'
    );
    expect(screen.getByTestId('question-drawer-list')).toHaveTextContent('香烟汇率为何波动');
    fireEvent.click(allCheckbox);
    await waitFor(async () => {
      const b1 = await adapter.getPaperBundle('p001');
      expect(b1.notesUser.open_questions[0]?.resolved).toBe(true);
    });
    fireEvent.click(screen.getByTestId('close-question-drawer-btn'));

    // Start timer then navigate away -> unmount flushes active session to disk
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    fireEvent.click(screen.getByTestId('workbench-back-overview-btn'));
    await screen.findByTestId('overview-page');

    await waitFor(async () => {
      const b2 = await adapter.getPaperBundle('p002');
      expect(b2.sessions.sessions).toHaveLength(1);
    });
  });

  it('renders R8 dual-dimension progress, key-core badges, and optional M5 annotation link chips in SevenColumnNotes', async () => {
    const notes = createEmptyUserNotes();
    notes.basic_info = 'Radford 1945';
    notes.mechanism_or_identification = '配给冲击';
    const onJump = vi.fn();

    render(
      <SevenColumnNotes
        paperId="p001"
        initialNotes={notes}
        aiRef={null}
        noteTemplate={ECONOMICS_PRESET_DATA.note_template}
        onNotesUpdated={() => undefined}
        onAiRefUpdated={() => undefined}
        onOpenQuestionDrawer={() => undefined}
        onRefreshState={async () => undefined}
        annotationLinks={[
          {
            id: 'ann_1',
            fieldKey: 'key_findings',
            quote: 'Cigarettes became the medium of exchange',
            color: 'butter',
          },
          {
            id: 'ann_2',
            fieldKey: 'other_text',
            quote: 'See appendix table',
            color: 'mint',
          },
        ]}
        highlightedFieldKey="key_findings"
        onJumpToAnnotation={onJump}
      />
    );

    expect(screen.getByTestId('note-dual-progress')).toHaveTextContent(
      '已完成 2/7（核心 4/5/6 栏 1/3）'
    );
    expect(screen.getByTestId('key-core-badge-mechanism_or_identification')).toHaveTextContent('关键');
    expect(screen.getByTestId('key-core-badge-key_findings')).toHaveTextContent('关键');
    expect(screen.getByTestId('key-core-badge-critical_thinking')).toHaveTextContent('关键');
    expect(screen.queryByTestId('key-core-badge-basic_info')).not.toBeInTheDocument();

    expect(screen.getByTestId('note-column-key_findings')).toHaveAttribute('data-highlighted', 'true');
    fireEvent.click(screen.getByTestId('note-annotation-chip-ann_1'));
    expect(onJump).toHaveBeenCalledWith('ann_1');
    fireEvent.click(screen.getByTestId('note-annotation-chip-ann_2'));
    expect(onJump).toHaveBeenCalledWith('ann_2');
  });
});
