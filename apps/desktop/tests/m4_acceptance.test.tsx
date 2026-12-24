// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildFallbackClipboardPrompt,
  computePeriodStats,
  CORE_NOTE_FIELD_KEYS,
  createEmptyUserNotes,
  ECONOMICS_PRESET_DATA,
  parseFallbackSinglePaperFeedback,
  type AiRefNotes,
  type PaperBundle,
  type ReportPeriodType,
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
  sanitizeRenderedHtml,
  type PdfJsModuleLike,
} from '../src/components/PaperReader.js';
import { SplitPane } from '../src/components/SplitPane.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

interface Hooks {
  pickPaperFileImpl?: () => Promise<{
    canceled: boolean;
    filePath?: string;
    fileName?: string;
    sourceType?: 'pdf' | 'md' | 'txt';
  }>;
  writeClipboardTextSpy?: (text: string) => void;
  generateSingleFeedbackImpl?: (paperId: string) => Promise<AiRefNotes>;
  onRegisterFlush?: (fn: () => Promise<void> | void) => void;
}

function createApi(adapter: FsStorageAdapter, hooks: Hooks = {}): AntiEconomicDesktopApi {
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
    throw new Error('Not invoked in M4 acceptance test');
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
      throw new Error('[OFFLINE_MODE_BLOCKED] 当前处于离线模式，请使用复制/回填兜底。');
    },
    generateRollingBatchReport: unused,
    generateKnowledgeClusters: unused,
    generatePeriodReview: unused,
    buildFallbackPrompt: async (task) => {
      if (task.kind !== 'single_paper_feedback') throw new Error('Unexpected fallback kind');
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
      if (task.kind !== 'single_paper_feedback') throw new Error('Unexpected fallback kind');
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
    openSafeExternal: async () => undefined,
    showNotification: async () => undefined,
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
      friendShareReady: true,
      registeredTranslators: [],
    }),
    exportSanitizedNotePackage: unused,
    onBeforeQuitFlush: (handler) => {
      hooks.onRegisterFlush?.(handler);
      return () => undefined;
    },
  };
}

describe('M4 Acceptance: Workbench SplitPane, Offline Reader, Timer, Blindfold & Notes Loop', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m4-acc-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
    setDesktopApiForTesting(createApi(adapter));
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('supports empty-source preset mode (notes & timer usable), Ye Tan 1998 MD rendering, XSS sanitization & zero external requests', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const yeTanPath = path.resolve(
      __dirname,
      '../../../packages/core/tests/fixtures/ye_tan_1998.md'
    );

    setDesktopApiForTesting(
      createApi(adapter, {
        pickPaperFileImpl: async () => ({
          canceled: false,
          filePath: yeTanPath,
          fileName: 'ye_tan_1998.md',
          sourceType: 'md',
        }),
      })
    );

    render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');

    // Empty-source preset paper view
    const emptyCard = await screen.findByTestId('reader-empty-source-card');
    expect(emptyCard).toHaveTextContent('战俘营里的经济组织');
    expect(emptyCard).toHaveTextContent('推荐理由与导读摘要');
    expect(emptyCard).toHaveTextContent('官方免费获取提示');
    expect(screen.getByTestId('reader-import-source-btn')).toBeInTheDocument();

    // Notes & Timer work BEFORE attaching any source file
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    fireEvent.click(screen.getByTestId('timer-stop-btn'));
    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions).toHaveLength(1);
    });

    fireEvent.change(screen.getByTestId('note-textarea-basic_info'), {
      target: { value: '无原文预置态下先记一笔' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-basic_info'));
    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.notesUser.basic_info).toBe('无原文预置态下先记一笔');
    });

    // Attach Ye Tan 1998 MD -> renders Chinese markdown cleanly
    fireEvent.click(screen.getByTestId('reader-import-source-btn'));
    const mdProse = await screen.findByTestId('markdown-reader-content');
    expect(mdProse).toHaveTextContent('“中国经济学”寻根');
    expect(mdProse).toHaveTextContent('语源考证');
    expect(mdProse.querySelectorAll('script')).toHaveLength(0);

    // XSS sanitization check on Markdown + KaTeX
    const sanitizedMd = renderMarkdownWithKatex(
      '# 标题\n\n公式 $\\pi = 3.14$\n\n<script>alert(1)</script><iframe src="https://evil.test"></iframe><a href="javascript:alert(2)" onclick="evil()">bad</a>'
    );
    expect(sanitizedMd).toContain('katex');
    expect(sanitizedMd).not.toContain('<script');
    expect(sanitizedMd).not.toContain('<iframe');
    expect(sanitizedMd).not.toContain('javascript:');
    expect(sanitizedMd).not.toContain('onclick');
    expect(sanitizeRenderedHtml('<img src="x" onerror="boom()">')).not.toContain('onerror');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('forces local ./pdfjs/ config (zero CDN) on JS-generated PDF & shows scan warning when hasTextLayer === false', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const twoColPdf = buildMinimalPdfBuffer([
      {
        width: 612,
        height: 792,
        blocks: [
          { text: 'Header Line', x: 100, y: 740, fontSize: 14 },
          { text: 'Left Col Text', x: 50, y: 680, fontSize: 11 },
          { text: 'Right Col Text', x: 340, y: 680, fontSize: 11 },
        ],
      },
    ]);
    const textPdfBundle = await adapter.importPaper({
      title: 'JS Generated PDF',
      author: 'Tester',
      year: 2026,
      sourceFile: { fileName: 'gen.pdf', sourceType: 'pdf', bytes: twoColPdf },
    });
    expect(textPdfBundle.extractedText?.hasTextLayer).toBe(true);

    const scannedPdf = buildMinimalPdfBuffer([{ lines: [] }]);
    const scannedBundle = await adapter.importPaper({
      title: 'Scanned PDF',
      author: 'Scanner',
      year: 1950,
      sourceFile: { fileName: 'scan.pdf', sourceType: 'pdf', bytes: scannedPdf },
    });
    expect(scannedBundle.extractedText?.hasTextLayer).toBe(false);

    const getDocSpy = vi.fn(() => ({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getViewport: () => ({ width: 612, height: 792 }),
          render: () => ({ promise: Promise.resolve() }),
          getTextContent: async () => ({ items: [] }),
        }),
        destroy: async () => undefined,
      }),
    }));
    const fakePdfJs: PdfJsModuleLike = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: getDocSpy,
    };

    // Render scanned PDF bundle
    render(
      <PaperReader
        bundle={scannedBundle}
        sourceBytes={scannedPdf}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        pdfJsLoader={async () => fakePdfJs}
      />
    );

    expect(await screen.findByTestId('pdf-scan-warning')).toBeInTheDocument();
    await waitFor(() => expect(getDocSpy).toHaveBeenCalledTimes(1));

    expect(fakePdfJs.GlobalWorkerOptions.workerSrc).toBe('./pdfjs/pdf.worker.min.mjs');
    const opts = (getDocSpy.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(opts).toMatchObject({
      cMapUrl: './pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './pdfjs/standard_fonts/',
      useSystemFonts: false,
      isEvalSupported: false,
      useWorkerFetch: false,
    });
    expect(OFFLINE_PDFJS_CONFIG.cMapUrl).toBe('./pdfjs/cmaps/');
    expect(JSON.stringify(opts)).not.toMatch(/https?:\/\//i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resizes SplitPane via mouse drag & keyboard arrows and toggles Step 5 blindfold/peek states', async () => {
    const onRatioChange = vi.fn();
    render(
      <SplitPane
        left={<div>LEFT</div>}
        right={<div>RIGHT</div>}
        onRatioChange={onRatioChange}
      />
    );

    const resizer = screen.getByTestId('split-pane-resizer');
    const container = resizer.parentElement!;
    Object.defineProperty(container, 'getBoundingClientRect', {
      value: () => ({ left: 0, width: 1000, top: 0, height: 500, right: 1000, bottom: 500 }),
    });

    fireEvent.mouseDown(resizer, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 350 });
    fireEvent.mouseUp(window);
    expect(resizer).toHaveAttribute('aria-valuenow', '35');

    fireEvent.keyDown(resizer, { key: 'ArrowRight', shiftKey: true });
    expect(resizer).toHaveAttribute('aria-valuenow', '40');
    fireEvent.keyDown(resizer, { key: 'End' });
    expect(resizer).toHaveAttribute('aria-valuenow', '75');
    fireEvent.keyDown(resizer, { key: 'Home' });
    expect(resizer).toHaveAttribute('aria-valuenow', '25');
    expect(onRatioChange).toHaveBeenCalled();

    cleanup();

    // Test blindfold in WorkbenchPage
    render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');
    await screen.findByTestId('five-step-timer-bar');

    // Manual toggle on Step 1
    fireEvent.click(screen.getByTestId('toggle-blindfold-btn'));
    expect(screen.getByTestId('reader-blindfold-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('toggle-blindfold-btn'));
    expect(screen.queryByTestId('reader-blindfold-overlay')).not.toBeInTheDocument();

    // Switching to Step 5 auto-activates blindfold; peek & reclose work
    fireEvent.click(screen.getByTestId('step-pill-5'));
    expect(await screen.findByTestId('reader-blindfold-overlay')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('peek-source-btn'));
    expect(screen.queryByTestId('reader-blindfold-overlay')).not.toBeInTheDocument();
    expect(screen.getByTestId('reader-peek-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reclose-source-btn'));
    expect(screen.getByTestId('reader-blindfold-overlay')).toBeInTheDocument();
  });

  it('enforces 5-step timer durations [5,18,12,25,15], manual validation, paper-switch flush & before-quit flush', async () => {
    let quitFlushFn: (() => Promise<void> | void) | null = null;
    setDesktopApiForTesting(
      createApi(adapter, {
        onRegisterFlush: (fn) => {
          quitFlushFn = fn;
        },
      })
    );

    render(<App initialPage="workbench" />);
    await screen.findByTestId('five-step-timer-bar');

    const expectedClockByStep: Array<[number, string]> = [
      [1, '05:00'],
      [2, '18:00'],
      [3, '12:00'],
      [4, '25:00'],
      [5, '15:00'],
    ];
    for (const [step, clock] of expectedClockByStep) {
      fireEvent.click(screen.getByTestId(`step-pill-${step}`));
      expect(screen.getByTestId('timer-clock-display')).toHaveTextContent(clock);
    }

    // Manual session validation
    fireEvent.click(screen.getByTestId('toggle-sessions-history-btn'));
    const input = screen.getByTestId('manual-session-input');
    const submit = screen.getByTestId('manual-session-submit-btn');

    for (const invalid of ['10:00-11:00 2026/12/23', '10:00-11:00, 2026/02/30', '21:00-20:00, 2026/12/23']) {
      fireEvent.change(input, { target: { value: invalid } });
      fireEvent.click(submit);
      expect(await screen.findByTestId('session-form-error')).toBeInTheDocument();
    }

    // Valid manual entry
    fireEvent.change(input, { target: { value: '19:00-19:25, 2026/12/23' } });
    fireEvent.click(submit);
    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.sessions.sessions).toHaveLength(1);
      expect(b.sessions.sessions[0]!.duration_seconds).toBe(25 * 60);
    });

    // Start timer on p001, then switch to p002 -> paper-switch flushes p001 session
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    fireEvent.change(screen.getByTestId('workbench-paper-select'), {
      target: { value: 'p002' },
    });
    await waitFor(async () => {
      const b1 = await adapter.getPaperBundle('p001');
      expect(b1.sessions.sessions).toHaveLength(2);
    });

    // Wait for p002 bundle and flush state to settle, then start timer on p002 and trigger Electron before-quit flush
    await waitFor(() => {
      expect(screen.getByTestId('workbench-paper-title')).toHaveTextContent('知识在社会中的运用');
    });
    await new Promise((r) => setTimeout(r, 80));
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    expect(quitFlushFn).not.toBeNull();
    await act(async () => {
      await quitFlushFn?.();
    });
    await waitFor(async () => {
      const b2 = await adapter.getPaperBundle('p002');
      expect(b2.sessions.sessions).toHaveLength(1);
    });
  });

  it('completes 7-col read sync (+1/-1 on Overview), anti-spoiler lock/unlock/relock, ? preservation & fallback loop', async () => {
    const clipboardSpy = vi.fn();
    setDesktopApiForTesting(createApi(adapter, { writeClipboardTextSpy: clipboardSpy }));

    render(<App initialPage="workbench" />);
    await screen.findByTestId('seven-column-notes');

    // Fill 4 columns with only 1 key-core column (cols 1,2,3,4) -> still UNREAD under R8
    const fourWithOneCore: Array<[string, string]> = [
      ['basic_info', 'Radford (1945), Economica'],
      ['research_question', '战俘营货币如何自发形成？'],
      ['marginal_contribution', '真实货币起源田野记录'],
      ['mechanism_or_identification', '香烟配给外生冲击'],
    ];
    for (const [k, v] of fourWithOneCore) {
      fireEvent.change(screen.getByTestId(`note-textarea-${k}`), { target: { value: v } });
      fireEvent.blur(screen.getByTestId(`note-textarea-${k}`));
    }

    await waitFor(() => {
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent(
        '4/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
      );
      expect(screen.getByTestId('paper-unread-badge')).toBeInTheDocument();
      expect(screen.getByTestId('notes-save-status')).toHaveTextContent('已自动保存');
    });

    // Check Overview three circles -> still 0 read / 10 unread
    fireEvent.click(screen.getByTestId('workbench-back-overview-btn'));
    await screen.findByTestId('overview-page');
    expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('0');
    expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('10');

    // Return to Workbench, fill 2nd key-core column (key_findings) -> reaches 5/7 & 2/3 key-core -> READ (+1)
    fireEvent.click(screen.getByTestId('continue-reading-btn'));
    await screen.findByTestId('seven-column-notes');
    fireEvent.change(screen.getByTestId('note-textarea-key_findings'), {
      target: { value: '配给增加推高香烟计价物价' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-key_findings'));
    await waitFor(() => {
      expect(screen.getByTestId('paper-read-badge')).toBeInTheDocument();
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent(
        '5/7 栏已完成（已达标 · 已读）'
      );
      expect(screen.getByTestId('notes-save-status')).toHaveTextContent('已自动保存');
    });

    fireEvent.click(screen.getByTestId('workbench-back-overview-btn'));
    await screen.findByTestId('overview-page');
    await waitFor(() => {
      expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('1');
      expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('9');
    });

    // Return, clear key_findings -> key-core drops to 1 -> reverts to UNREAD -> Overview becomes 0 read / 10 unread
    fireEvent.click(screen.getByTestId('continue-reading-btn'));
    await screen.findByTestId('seven-column-notes');
    fireEvent.change(screen.getByTestId('note-textarea-key_findings'), { target: { value: '  ' } });
    fireEvent.blur(screen.getByTestId('note-textarea-key_findings'));
    await waitFor(() => {
      expect(screen.getByTestId('paper-unread-badge')).toBeInTheDocument();
      expect(screen.getByTestId('notes-save-status')).toHaveTextContent('已自动保存');
    });

    fireEvent.click(screen.getByTestId('workbench-back-overview-btn'));
    await screen.findByTestId('overview-page');
    await waitFor(() => {
      expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('0');
    });

    // Go back, refill key_findings, fill critical_thinking & 7th column -> 7/7 READ, then test QuestionBankDrawer
    fireEvent.click(screen.getByTestId('continue-reading-btn'));
    await screen.findByTestId('seven-column-notes');
    fireEvent.change(screen.getByTestId('note-textarea-key_findings'), {
      target: { value: '配给增加推高香烟计价物价' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-key_findings'));
    fireEvent.change(screen.getByTestId('note-textarea-critical_thinking'), {
      target: { value: '问题一：非吸烟者偏好如何建模？\nQuestion 2: Black market arbitrage?' },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-critical_thinking'));
    fireEvent.click(screen.getByTestId('no-other-supplement-checkbox'));
    await waitFor(() => {
      expect(screen.getByTestId('paper-read-badge')).toBeInTheDocument();
      expect(screen.getByTestId('note-completion-summary')).toHaveTextContent('7/7 栏已完成（已读）');
    });

    fireEvent.click(screen.getByTestId('open-question-drawer-btn'));
    const drawer = await screen.findByTestId('question-bank-drawer');
    const qCheckboxes = within(drawer).getAllByRole('checkbox');
    expect(qCheckboxes).toHaveLength(2);
    // Mark first question resolved
    fireEvent.click(qCheckboxes[0]!);
    await waitFor(() => expect(qCheckboxes[0]).toBeChecked());

    // Filter by resolved & search inside drawer
    fireEvent.change(within(drawer).getByLabelText('疑问解决状态筛选'), {
      target: { value: 'resolved' },
    });
    expect(within(drawer).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(within(drawer).getByLabelText('疑问解决状态筛选'), {
      target: { value: 'all' },
    });
    fireEvent.change(within(drawer).getByLabelText('搜索疑问关键词'), {
      target: { value: 'arbitrage' },
    });
    expect(within(drawer).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('close-question-drawer-btn'));

    // Re-edit critical_thinking adding a 3rd question -> original resolved status preserved!
    fireEvent.change(screen.getByTestId('note-textarea-critical_thinking'), {
      target: {
        value:
          '问题一：非吸烟者偏好如何建模？\nQuestion 2: Black market arbitrage?\n新增盲区：战俘营通胀预期如何形成？',
      },
    });
    fireEvent.blur(screen.getByTestId('note-textarea-critical_thinking'));
    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p001');
      expect(b.notesUser.open_questions).toHaveLength(3);
      expect(b.notesUser.open_questions.find((q) => q.text.includes('非吸烟者'))?.resolved).toBe(true);
      expect(b.notesUser.open_questions.find((q) => q.text.includes('通胀预期'))?.resolved).toBe(false);
    });

    // Offline fallback prompt modal -> copy + invalid JSON error + valid JSON save + anti-spoiler lock/unlock/relock
    fireEvent.click(screen.getByTestId('open-ai-fallback-btn'));
    const modal = await screen.findByTestId('ai-fallback-modal');
    await waitFor(() =>
      expect(within(modal).getByLabelText('待复制提示词')).not.toHaveValue('正在生成提示词...')
    );
    fireEvent.click(screen.getByTestId('copy-fallback-prompt-btn'));
    expect(clipboardSpy).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByTestId('fallback-response-textarea'), {
      target: { value: 'not-valid-json' },
    });
    fireEvent.click(screen.getByTestId('parse-fallback-response-btn'));
    expect(await screen.findByTestId('fallback-modal-error')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('fallback-response-textarea'), {
      target: {
        value: JSON.stringify({
          basic_info: 'AI 1',
          research_question: 'AI 2',
          marginal_contribution: 'AI 3',
          mechanism_or_identification: 'AI 4',
          key_findings: 'AI 5',
          critical_thinking: 'AI 6',
        }),
      },
    });
    fireEvent.click(screen.getByTestId('parse-fallback-response-btn'));
    await waitFor(() => expect(screen.queryByTestId('ai-fallback-modal')).not.toBeInTheDocument());

    // Anti-spoiler: locked initially -> unlock -> clear user field -> auto-relocks in UI & on disk
    expect(screen.queryByTestId('ai-ref-content-research_question')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('unlock-ai-btn-research_question'));
    expect(await screen.findByTestId('ai-ref-content-research_question')).toHaveTextContent('AI 2');

    fireEvent.change(screen.getByTestId('note-textarea-research_question'), { target: { value: '' } });
    fireEvent.blur(screen.getByTestId('note-textarea-research_question'));
    await waitFor(async () => {
      expect(screen.queryByTestId('ai-ref-content-research_question')).not.toBeInTheDocument();
      expect(screen.getByTestId('unlock-ai-btn-research_question')).toBeDisabled();
      const b = await adapter.getPaperBundle('p001');
      expect(b.notesAiRef?.unlocked_fields.research_question).toBe(false);
    });
  });
});
