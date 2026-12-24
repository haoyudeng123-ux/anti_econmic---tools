// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PaperAnnotationsFile,
  type PaperBundle,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { PaperReader } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function makeBundle(paperId: string, title: string, sourceType: 'pdf' | 'md' = 'pdf'): PaperBundle {
  const now = '2026-12-24T09:00:00.000Z';
  return {
    meta: {
      paper_id: paperId,
      dir_name: `${paperId}_dir`,
      preset_id: null,
      title,
      chinese_title: title,
      author: 'Author',
      year: 2026,
      journal: 'AER',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'micro_mechanism',
      math_level: '中',
      math_level_score: 2,
      suggested_stage: '精读',
      suggested_order: null,
      tags: ['博弈论'],
      reason: '测试论文',
      source_rel_path: `source/${paperId}.${sourceType}`,
      source_type: sourceType,
      current_step: 1,
      created_at: now,
      updated_at: now,
      last_opened_at: now,
    },
    notesUser: {
      basic_info: '',
      research_question: '',
      marginal_contribution: '',
      mechanism_or_identification: '',
      key_findings: '',
      critical_thinking: '',
      other_text: '',
      no_other_supplement: false,
      open_questions: [],
      first_completed_at: null,
      updated_at: now,
    },
    notesAiRef: null,
    sessions: {
      paper_id: paperId,
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: `${title} paragraph one.\n\n${title} paragraph two.`,
      pageCount: 2,
      pages: [
        {
          pageNumber: 1,
          text: `${title} paragraph one.`,
          blocks: [
            {
              id: `${paperId}_p1_b1`,
              pageNumber: 1,
              blockType: 'body',
              paragraphIndex: 1,
              text: `${title} paragraph one.`,
            },
          ],
        },
        {
          pageNumber: 2,
          text: `${title} paragraph two.`,
          blocks: [
            {
              id: `${paperId}_p2_b1`,
              pageNumber: 2,
              blockType: 'body',
              paragraphIndex: 2,
              text: `${title} paragraph two.`,
            },
          ],
        },
      ],
      paragraphs: [
        { index: 1, pageStart: 1, pageEnd: 1, blockType: 'body', text: `${title} paragraph one.` },
        { index: 2, pageStart: 2, pageEnd: 2, blockType: 'body', text: `${title} paragraph two.` },
      ],
      layoutVersion: '2.0.0',
    },
  };
}

function makeBootstrap(bundles: PaperBundle[]): AppBootstrapPayload {
  return {
    dataRoot: 'C:\\mock',
    dataDirMode: 'default',
    config: {
      schema_version: '1.0.0',
      language: 'zh-CN',
      offline_mode: false,
      auto_trigger_rolling_report: false,
      selected_ai_config_id: null,
      custom_icon_rel_path: null,
      ai_providers: [],
      data_dir_mode: 'default',
      updated_at: '2026-12-24T09:00:00.000Z',
    },
    plan: {
      id: 'default_plan',
      title: '测试计划',
      startDate: '2026-12-01',
      endDate: '2027-01-31',
      targetPapers: 10,
      weeklyTargetMinutes: 180,
      updatedAt: '2026-12-24T09:00:00.000Z',
    },
    papers: bundles.map((b) => ({
      paper_id: b.meta.paper_id,
      dir_name: b.meta.dir_name,
      preset_id: null,
      title: b.meta.title,
      chinese_title: b.meta.chinese_title,
      author: b.meta.author,
      year: b.meta.year,
      journal: b.meta.journal,
      tags: b.meta.tags,
      tier_code: b.meta.tier_code,
      suggested_order: null,
      current_step: 1,
      is_read: false,
      completed_count: 0,
      missing_keys: [],
      missing_labels: [],
      total_minutes: 0,
      open_questions_count: 0,
      unresolved_questions_count: 0,
      has_source: true,
      source_type: b.meta.source_type,
      last_opened_at: b.meta.last_opened_at,
      first_completed_at: null,
      updated_at: b.meta.updated_at,
    })),
    rollingReports: [],
    presetsMeta: ECONOMICS_PRESET_DATA.meta,
    readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
    noteTemplate: ECONOMICS_PRESET_DATA.note_template,
    paperSources: ECONOMICS_PRESET_DATA.paper_sources,
    freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
    customIconDataUrl: null,
  };
}

describe('Phase 2: Free Ink Pen/Highlighter, 4-Zone Annotations & Multi-Tab Keep-Alive Workbench', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
    window.localStorage?.clear?.();
  });

  it('draws pen & ellipse strokes on PDF canvas and para-gap sketchpad, places margin notes, and unifies Undo/Redo', async () => {
    const savedRef: { current: PaperAnnotationsFile | null } = { current: null };
    const savePaperAnnotations = vi.fn(async (_pid: string, next: PaperAnnotationsFile) => {
      savedRef.current = next;
      return next;
    });

    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      getPaperAnnotations: async () =>
        savedRef.current ?? {
          schema_version: '1.0.0',
          paper_id: 'p_ink',
          items: [],
          updated_at: '2026-12-24T09:00:00.000Z',
        },
      savePaperAnnotations,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const bundle = makeBundle('p_ink', '囚徒困境讲义', 'pdf');
    const fakePdfJsLoader = async () => ({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({
              width: 600 * scale,
              height: 400 * scale,
            }),
            render: () => ({ promise: Promise.resolve() }),
          }),
          destroy: async () => undefined,
        }),
      }),
    });

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={new Uint8Array([37, 80, 68, 70])}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        pdfJsLoader={fakePdfJsLoader}
      />
    );

    // 1. Select pen tool and draw on PDF canvas overlay
    fireEvent.click(screen.getByTestId('ink-tool-pen'));
    const pdfOverlay = screen.getByTestId('pdf-ink-overlay');
    fireEvent.pointerDown(pdfOverlay, { pointerId: 1, pointerType: 'pen', button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(pdfOverlay, { pointerId: 1, pointerType: 'pen', clientX: 160, clientY: 140 });
    fireEvent.pointerUp(pdfOverlay, { pointerId: 1, pointerType: 'pen', clientX: 160, clientY: 140 });

    await waitFor(() => {
      expect(savedRef.current?.inkStrokes).toHaveLength(1);
    });
    expect(savedRef.current?.inkStrokes?.[0]?.anchorSpace).toBe('pdf_page');
    expect(savedRef.current?.inkStrokes?.[0]?.tool).toBe('pen');

    // 2. Select ellipse (circle) tool and draw a circle on PDF page
    fireEvent.click(screen.getByTestId('ink-tool-ellipse'));
    fireEvent.pointerDown(pdfOverlay, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 200, clientY: 120 });
    fireEvent.pointerMove(pdfOverlay, { pointerId: 2, pointerType: 'mouse', clientX: 260, clientY: 180 });
    fireEvent.pointerUp(pdfOverlay, { pointerId: 2, pointerType: 'mouse', clientX: 260, clientY: 180 });

    await waitFor(() => {
      expect(savedRef.current?.inkStrokes).toHaveLength(2);
    });
    expect(savedRef.current?.inkStrokes?.[1]?.tool).toBe('ellipse');

    // 3. Unified Undo removes the ellipse, Redo brings it back
    fireEvent.click(screen.getByTestId('annotation-undo-btn'));
    await waitFor(() => {
      expect(savedRef.current?.inkStrokes).toHaveLength(1);
    });
    fireEvent.click(screen.getByTestId('annotation-redo-btn'));
    await waitFor(() => {
      expect(savedRef.current?.inkStrokes).toHaveLength(2);
    });

    // 4. Add free margin note on PDF left rail & paragraph #P1 right rail
    fireEvent.click(screen.getByTestId('pdf-add-margin-left-btn'));
    fireEvent.change(screen.getByTestId('pdf-free-pin-input'), {
      target: { value: '左侧眉批：双圈为纳什均衡' },
    });
    fireEvent.click(screen.getByTestId('pdf-free-pin-submit'));
    await waitFor(() => {
      expect(screen.getByTestId('pdf-margin-left')).toHaveTextContent('左侧眉批：双圈为纳什均衡');
    });

    fireEvent.click(screen.getByTestId('add-margin-right-p1'));
    fireEvent.change(screen.getByTestId('margin-note-input-p1'), {
      target: { value: '段落右侧批注：关注对称成本假设' },
    });
    fireEvent.click(screen.getByTestId('margin-note-submit-p1'));
    await waitFor(() => {
      expect(screen.getByTestId('para-margin-right-1')).toHaveTextContent('段落右侧批注：关注对称成本假设');
    });

    // 5. Open between-paragraph derivation sketchpad and draw a stroke in para_gap space
    fireEvent.click(screen.getByTestId('toggle-para-gap-p1'));
    const gapCanvas = screen.getByTestId('para-gap-canvas-p1');
    fireEvent.pointerDown(gapCanvas, { pointerId: 3, pointerType: 'pen', button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(gapCanvas, { pointerId: 3, pointerType: 'pen', clientX: 120, clientY: 90 });
    fireEvent.pointerUp(gapCanvas, { pointerId: 3, pointerType: 'pen', clientX: 120, clientY: 90 });

    await waitFor(() => {
      expect(savedRef.current?.inkStrokes?.some((s) => s.anchorSpace === 'para_gap')).toBe(true);
    });
  });

  it('supports browser-style multi-tab parallel workbench with LRU cache & AppShell keep-alive across Whiteboard', async () => {
    const b1 = makeBundle('p001', '古诺模型精读', 'md');
    const b2 = makeBundle('p002', '伯特兰德价格竞争', 'md');
    const bundleMap = new Map<string, PaperBundle>([
      ['p001', b1],
      ['p002', b2],
    ]);
    const bootstrap = makeBootstrap([b1, b2]);

    const readPaperSourceBytes = vi.fn(async (pid: string) =>
      new TextEncoder().encode(`# ${pid}\n\nSample body for ${pid}.`)
    );

    setDesktopApiForTesting({
      bootstrap: async () => bootstrap,
      getAppState: async () => ({
        dataRoot: bootstrap.dataRoot,
        dataDirMode: bootstrap.dataDirMode,
        config: bootstrap.config,
        plan: bootstrap.plan,
        papers: bootstrap.papers,
        rollingReports: [],
        customIconDataUrl: null,
      }),
      getPaperBundle: async (pid: string) => bundleMap.get(pid)!,
      readPaperSourceBytes,
      markPaperOpened: async (pid: string) => bundleMap.get(pid)!.meta,
      getPaperTranslation: async () => null,
      getPaperAnnotations: async (pid: string) => ({
        schema_version: '1.0.0',
        paper_id: pid,
        items: [],
        updated_at: '2026-12-24T09:00:00.000Z',
      }),
      getAiUsageSummary: async () => ({
        requestCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHitTokens: 0,
        reasoningTokens: 0,
      }),
      onBeforeQuitFlush: () => () => undefined,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    render(<App initialPage="workbench" />);

    await screen.findByTestId('workbench-tab-p001');
    expect(screen.getByTestId('workbench-paper-title')).toHaveTextContent('古诺模型精读');
    expect(readPaperSourceBytes).toHaveBeenCalledTimes(1);

    // Open Paper 2 in a parallel tab via the '+' button
    fireEvent.click(screen.getByTestId('workbench-tab-add-btn'));
    fireEvent.click(screen.getByTestId('workbench-tab-pick-p002'));

    await waitFor(() => {
      expect(screen.getByTestId('workbench-tab-p002')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('workbench-paper-title')).toHaveTextContent('伯特兰德价格竞争');
    });
    expect(readPaperSourceBytes).toHaveBeenCalledTimes(2);

    // Switch back to Paper 1 tab -> served from LRU cache (0 extra byte reads!)
    fireEvent.click(screen.getByTestId('workbench-tab-p001'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-tab-p001')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('workbench-paper-title')).toHaveTextContent('古诺模型精读');
    });
    expect(readPaperSourceBytes).toHaveBeenCalledTimes(2);

    // Switch to Whiteboard and back -> Workbench stays mounted (keep-alive) & tabs preserved!
    fireEvent.click(screen.getByTestId('nav-whiteboard'));
    await screen.findByTestId('whiteboard-page');
    fireEvent.click(screen.getByTestId('nav-workbench'));
    expect(screen.getByTestId('workbench-tab-p001')).toBeInTheDocument();
    expect(screen.getByTestId('workbench-tab-p002')).toBeInTheDocument();
    expect(readPaperSourceBytes).toHaveBeenCalledTimes(2);

    // Close Paper 2 tab
    fireEvent.click(screen.getByTestId('workbench-tab-close-p002'));
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-tab-p002')).not.toBeInTheDocument();
    });
  });
});
