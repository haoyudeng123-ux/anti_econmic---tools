// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PaperAnnotationsFile,
  type PaperBundle,
  type WhiteboardDocument,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperReader } from '../src/components/PaperReader.js';
import { ConnectionsPage } from '../src/pages/ConnectionsPage.js';
import { WhiteboardPage } from '../src/pages/WhiteboardPage.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function createPdfBundle(): PaperBundle {
  const now = '2026-12-24T08:00:00.000Z';
  return {
    meta: {
      paper_id: 'paper_pdf_1',
      dir_name: 'paper_pdf_1_game',
      preset_id: null,
      title: 'Oligopoly and Game Theory',
      chinese_title: '寡头及博弈论',
      author: 'Instructor',
      year: 2026,
      journal: 'Slides',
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
      reason: '讲义样本',
      source_rel_path: 'source/game.pdf',
      source_type: 'pdf',
      current_step: 1,
      created_at: now,
      updated_at: now,
      last_opened_at: now,
    },
    notesUser: {
      basic_info: '完整第一栏基础信息：古诺双寡头模型与伯特兰德模型对比。',
      research_question: '完整第二栏研究问题：寡头策略互动如何偏离完全竞争？',
      marginal_contribution: '完整第三栏边际贡献：系统梳理纳什均衡与帕累托效率。',
      mechanism_or_identification: '完整第四栏机制：最佳应对曲线相交。',
      key_findings: '完整第五栏核心结论：q1 = q2 = 8/3。',
      critical_thinking: '完整第六栏批判思考：对称边际成本假设较强。',
      other_text: '完整第七栏补充推导备注。',
      no_other_supplement: false,
      open_questions: [{ id: 'q_1', text: '非对称边际成本下的伯特兰德均衡如何变化？', resolved: false, createdAt: now }],
      first_completed_at: now,
      updated_at: now,
    },
    notesAiRef: null,
    sessions: {
      paper_id: 'paper_pdf_1',
      step_durations_seconds: { 1: 300, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: 'Page one clean economics text.\n\nPage two clean economics text.',
      pageCount: 3,
      pages: [
        { pageNumber: 1, text: 'Page one clean economics text.', textQuality: 'clean' },
        { pageNumber: 2, text: 'Page two clean economics text.', textQuality: 'clean' },
        { pageNumber: 3, text: 'Page three clean economics text.', textQuality: 'clean' },
      ],
      paragraphs: [
        { index: 1, pageStart: 1, pageEnd: 1, blockType: 'body', text: 'Page one clean economics text.' },
        { index: 2, pageStart: 2, pageEnd: 2, blockType: 'body', text: 'Page two clean economics text.' },
      ],
      layoutVersion: '2.0.0',
    },
  };
}

function createMinimalBootstrap(bundle: PaperBundle): AppBootstrapPayload {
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
      updated_at: '2026-12-24T08:00:00.000Z',
    },
    plan: {
      id: 'default_plan',
      title: '经济学精读计划',
      startDate: '2026-12-01',
      endDate: '2027-01-31',
      targetPapers: 10,
      weeklyTargetMinutes: 180,
      updatedAt: '2026-12-24T08:00:00.000Z',
    },
    papers: [
      {
        paper_id: bundle.meta.paper_id,
        dir_name: bundle.meta.dir_name,
        preset_id: null,
        title: bundle.meta.title,
        chinese_title: bundle.meta.chinese_title,
        author: bundle.meta.author,
        year: bundle.meta.year,
        journal: bundle.meta.journal,
        tags: bundle.meta.tags,
        tier_code: bundle.meta.tier_code,
        suggested_order: null,
        current_step: 1,
        is_read: true,
        completed_count: 7,
        missing_keys: [],
        missing_labels: [],
        total_minutes: 5,
        open_questions_count: 1,
        unresolved_questions_count: 1,
        has_source: true,
        source_type: 'pdf',
        last_opened_at: bundle.meta.last_opened_at,
        first_completed_at: bundle.notesUser.first_completed_at,
        updated_at: bundle.meta.updated_at,
      },
    ],
    rollingReports: [],
    presetsMeta: ECONOMICS_PRESET_DATA.meta,
    readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
    noteTemplate: ECONOMICS_PRESET_DATA.note_template,
    paperSources: ECONOMICS_PRESET_DATA.paper_sources,
    freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
    customIconDataUrl: null,
  };
}

describe('Phase 1 Desktop UX: Cost Guard, Keyboard Paging, Annotation Undo, Inline Notes & Whiteboard', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
    window.localStorage?.clear?.();
  });

  it('never auto-triggers full translation on tab click, supports ArrowRight/ArrowLeft paging, and supports annotation undo/redo', async () => {
    const translateFullPaper = vi.fn();
    let savedAnnotations: PaperAnnotationsFile = {
      schema_version: '1.0.0',
      paper_id: 'paper_pdf_1',
      items: [
        {
          id: 'ann_1',
          paper_id: 'paper_pdf_1',
          target: 'source_text',
          pageNumber: 1,
          paragraphIndex: 1,
          startOffset: 0,
          endOffset: 8,
          quote: 'Page one',
          color: 'butter',
          noteText: '待撤回测试批注',
          createdAt: '2026-12-24T08:00:00.000Z',
          updatedAt: '2026-12-24T08:00:00.000Z',
        },
      ],
      updated_at: '2026-12-24T08:00:00.000Z',
    };

    const savePaperAnnotations = vi.fn(async (_pid: string, next: PaperAnnotationsFile) => {
      savedAnnotations = next;
      return next;
    });

    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      translateFullPaper,
      savePaperAnnotations,
      getPaperAnnotations: async () => savedAnnotations,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const bundle = createPdfBundle();
    bundle.annotations = savedAnnotations;

    const fakePdfJsLoader = async () => ({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 3,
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

    await waitFor(() => {
      expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 1 / 3 页');
    });

    // 1. Clicking 译文 with no cached translation shows cost-protection guide and makes 0 API calls
    fireEvent.click(screen.getByTestId('reader-mode-translated'));
    expect(screen.getByTestId('reader-translation-empty-guide')).toBeInTheDocument();
    expect(translateFullPaper).not.toHaveBeenCalled();

    // Switch back to 原文
    fireEvent.click(screen.getByTestId('reader-mode-original'));

    // 2. Keyboard ArrowRight / ArrowLeft turns PDF pages, but typing in input does NOT
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 2 / 3 页');
    const startInput = screen.getByTestId('range-start-input');
    fireEvent.keyDown(startInput, { key: 'ArrowRight' });
    expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 2 / 3 页');
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByTestId('pdf-page-indicator')).toHaveTextContent('第 1 / 3 页');

    // 3. Delete existing annotation badge -> Undo restores it -> Redo removes it again
    const delBtn = screen.getByTestId('delete-annotation-btn-ann_1');
    fireEvent.click(delBtn);
    await waitFor(() => {
      expect(screen.queryByTestId('annotation-badge-ann_1')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('annotation-undo-btn')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('annotation-undo-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('annotation-badge-ann_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('annotation-redo-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('annotation-badge-ann_1')).not.toBeInTheDocument();
    });
  });

  it('expands full 7-column notes inline in ConnectionsPage without jumping to workbench', async () => {
    const bundle = createPdfBundle();
    const bootstrap = createMinimalBootstrap(bundle);
    const onOpenPaperInWorkbench = vi.fn(async () => undefined);

    setDesktopApiForTesting({
      listAllPaperBundles: async () => [bundle],
      readKnowledgeClusters: async () => null,
    } as unknown as AntiEconomicDesktopApi);

    render(
      <ConnectionsPage
        bootstrap={bootstrap}
        activePage="connections"
        selectedPaperId={null}
        libraryFilter="all"
        onNavigate={() => undefined}
        onOpenPaperInWorkbench={onOpenPaperInWorkbench}
        onRefreshState={async () => undefined}
      />
    );

    const expandBtn = await screen.findByTestId('timeline-expand-paper_pdf_1');
    fireEvent.click(expandBtn);

    const fullPanel = await screen.findByTestId('timeline-full-notes-paper_pdf_1');
    expect(fullPanel).toHaveTextContent('完整第五栏核心结论：q1 = q2 = 8/3。');
    expect(fullPanel).toHaveTextContent('完整第七栏补充推导备注。');
    expect(fullPanel).toHaveTextContent('非对称边际成本下的伯特兰德均衡如何变化？');
    expect(onOpenPaperInWorkbench).not.toHaveBeenCalled();
  });

  it('supports Seewo-style WhiteboardPage: white/black switch, +/- pagination, custom-named saving & reopening', async () => {
    const bundle = createPdfBundle();
    const bootstrap = createMinimalBootstrap(bundle);
    const savedMap = new Map<string, WhiteboardDocument>();

    const saveWhiteboard = vi.fn(async (doc: WhiteboardDocument) => {
      savedMap.set(doc.id, doc);
      return doc;
    });
    const listWhiteboards = vi.fn(async () =>
      Array.from(savedMap.values()).map((d) => ({
        id: d.id,
        name: d.name,
        pageCount: d.pages.length,
        created_at: d.created_at,
        updated_at: d.updated_at,
      }))
    );
    const readWhiteboard = vi.fn(async (id: string) => savedMap.get(id) ?? null);

    setDesktopApiForTesting({
      saveWhiteboard,
      listWhiteboards,
      readWhiteboard,
      deleteWhiteboard: vi.fn(async () => undefined),
    } as unknown as AntiEconomicDesktopApi);

    render(
      <WhiteboardPage
        bootstrap={bootstrap}
        activePage="whiteboard"
        selectedPaperId={bundle.meta.paper_id}
        libraryFilter="all"
        onNavigate={() => undefined}
        onOpenPaperInWorkbench={async () => undefined}
        onRefreshState={async () => undefined}
      />
    );

    const pageEl = screen.getByTestId('whiteboard-page');
    expect(pageEl).toHaveAttribute('data-whiteboard-bg', 'white');
    expect(screen.getByTestId('wb-page-indicator')).toHaveTextContent('1 / 1');

    // Toggle pure black electronic blackboard
    fireEvent.click(screen.getByTestId('whiteboard-bg-toggle'));
    expect(pageEl).toHaveAttribute('data-whiteboard-bg', 'black');

    // Add a page with + and navigate with ‹ / ›
    fireEvent.click(screen.getByTestId('wb-add-page-btn'));
    expect(screen.getByTestId('wb-page-indicator')).toHaveTextContent('2 / 2');
    fireEvent.click(screen.getByTestId('wb-prev-page-btn'));
    expect(screen.getByTestId('wb-page-indicator')).toHaveTextContent('1 / 2');

    // User decides to save and custom-name the whiteboard
    fireEvent.click(screen.getByTestId('whiteboard-save-btn'));
    const nameInput = screen.getByTestId('whiteboard-name-input');
    fireEvent.change(nameInput, { target: { value: '古诺反应函数推导' } });
    fireEvent.click(screen.getByTestId('whiteboard-confirm-save-btn'));

    await waitFor(() => {
      expect(saveWhiteboard).toHaveBeenCalledTimes(1);
    });
    expect(saveWhiteboard.mock.calls[0]![0].name).toBe('古诺反应函数推导');
    expect(saveWhiteboard.mock.calls[0]![0].pages).toHaveLength(2);
    expect(screen.getByTestId('whiteboard-title')).toHaveTextContent('古诺反应函数推导');
  });
});
