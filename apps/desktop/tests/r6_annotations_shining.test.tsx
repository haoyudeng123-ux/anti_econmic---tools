// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createEmptyAnnotationsFile,
  ECONOMICS_PRESET_DATA,
  type PaperAnnotationsFile,
  type PaperBundle,
  type PaperFullTranslationCache,
} from '@anti-economic/core';
import { bootstrapUserData, type FsStorageAdapter } from '@anti-economic/storage-node';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { PaperReader } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function createPdfStructuredBundle(): PaperBundle {
  const now = '2026-12-24T01:00:00.000Z';
  return {
    meta: {
      paper_id: 'p_r6_pdf',
      dir_name: 'p_r6_pdf_nber',
      preset_id: null,
      title: 'Venture Capital and QSBS',
      chinese_title: '风投与合格小企业股票',
      author: 'Denes',
      year: 2024,
      journal: 'NBER',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'empirical',
      math_level: '低',
      math_level_score: 2,
      suggested_stage: '',
      suggested_order: null,
      tags: ['VC'],
      reason: 'NBER working paper',
      source_rel_path: 'source/nber.pdf',
      source_type: 'pdf',
      current_step: 2,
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
      paper_id: 'p_r6_pdf',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: '1 Introduction\n\nWe assemble investment-level data from PitchBook.',
      pageCount: 1,
      layoutVersion: '2.0.0',
      processingStrategy: 'background_textify_with_canvas',
      paragraphs: [
        { index: 1, pageStart: 1, pageEnd: 1, blockType: 'heading', text: '1 Introduction' },
        {
          index: 2,
          pageStart: 1,
          pageEnd: 1,
          blockType: 'body',
          text: 'We assemble investment-level data from PitchBook.',
        },
      ],
      pages: [
        {
          pageNumber: 1,
          text: '1 Introduction\n\nWe assemble investment-level data from PitchBook.',
          blocks: [
            {
              id: 'p1_b1',
              pageNumber: 1,
              blockType: 'heading',
              paragraphIndex: 1,
              text: '1 Introduction',
            },
            {
              id: 'p1_b2',
              pageNumber: 1,
              blockType: 'body',
              paragraphIndex: 2,
              text: 'We assemble investment-level data from PitchBook.',
            },
          ],
          hasFootnoteRule: true,
          footnotes: [
            {
              indexLabel: '1',
              text: 'VC funds typically invest through preferred equity.',
              pageNumber: 1,
            },
          ],
          pageNumberLabel: '5',
        },
      ],
    },
  };
}

function createWorkbenchApi(adapter: FsStorageAdapter): AntiEconomicDesktopApi {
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

  return {
    bootstrap: async (): Promise<AppBootstrapPayload> => ({
      ...(await getState()),
      presetsMeta: ECONOMICS_PRESET_DATA.meta,
      readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
      noteTemplate: ECONOMICS_PRESET_DATA.note_template,
      paperSources: ECONOMICS_PRESET_DATA.paper_sources,
      freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
    }),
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
    getPaperBundle: (id) => adapter.getPaperBundle(id),
    markPaperOpened: (id) => adapter.markPaperOpened(id),
    importPaper: (input) => adapter.importPaper(input),
    attachSourceToPaper: (id, src) => adapter.attachSourceToPaper(id, src),
    readPaperSourceBytes: (id) => adapter.readPaperSourceBytes(id),
    savePaperMeta: (id, meta) => adapter.savePaperMeta(id, meta),
    saveUserNotes: (id, notes) => adapter.saveUserNotes(id, notes),
    saveAiRefNotes: (id, aiRef) => adapter.saveAiRefNotes(id, aiRef),
    appendReadingSessions: (id, s, inc) => adapter.appendReadingSessions(id, s, inc),
    saveSessionsFile: (id, sf) => adapter.saveSessionsFile(id, sf),
    ensureStructuredText: (id) => adapter.ensureStructuredText(id),
    getPaperAnnotations: (id) => adapter.readPaperAnnotations(id),
    savePaperAnnotations: (id, ann) => adapter.savePaperAnnotations(id, ann),
    testAiConnection: async () => ({
      ok: true,
      provider: 'openai_compatible',
      model: 'mock',
      message: 'ok',
      latencyMs: 1,
    }),
    listOllamaModels: async () => [],
    generateSinglePaperFeedback: async () => {
      throw new Error('not used');
    },
    generateRollingBatchReport: async () => {
      throw new Error('not used');
    },
    generateKnowledgeClusters: async () => {
      throw new Error('not used');
    },
    generatePeriodReview: async () => {
      throw new Error('not used');
    },
    buildFallbackPrompt: async () => {
      throw new Error('not used');
    },
    parseFallbackResponse: async () => {
      throw new Error('not used');
    },
    listRollingBatchReports: () => adapter.listRollingBatchReports(),
    readKnowledgeClusters: async () => null,
    saveKnowledgeClusters: async (s) => s,
    listPeriodReports: async () => [],
    savePeriodReport: async (r) => r,
    computePeriodStats: async () => {
      throw new Error('not used');
    },
    listAllPaperBundles: async () => [],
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
    pickPaperFile: async () => ({ canceled: true }),
    getPathForFile: () => '',
    writeClipboardText: async () => undefined,
    openSafeExternal: async () => undefined,
    showNotification: async () => undefined,
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
      friendShareReady: true,
      registeredTranslators: [],
    }),
    exportSanitizedNotePackage: async () => {
      throw new Error('not used');
    },
    onBeforeQuitFlush: () => () => undefined,
  };
}

describe('R3 UI + R6: Hierarchical Layout, Paper Annotations, Clean View, Bidirectional Linkage & Shining Theme', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-econ-r6-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('renders 4-layer hierarchical PDF text expanded by default and switches Shining / Night Ink / font preferences', async () => {
    const updateAppConfig = vi.fn(async () => (await adapter.readAppConfig()));
    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      getPaperAnnotations: async () => createEmptyAnnotationsFile('p_r6_pdf'),
      savePaperAnnotations: async (_id: string, f: PaperAnnotationsFile) => f,
      updateAppConfig,
      writeClipboardText: async () => undefined,
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const bundle = createPdfStructuredBundle();
    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={null}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={2}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    const readerShell = screen.getByTestId('paper-reader');
    expect(readerShell).toHaveAttribute('data-reader-theme', 'shining');
    expect(readerShell).toHaveAttribute('data-reader-font', 'serif');

    // PDF structured layer is visible & expanded by default (NOT wrapped inside a closed <details>)
    const pdfTextContent = await screen.findByTestId('pdf-text-content');
    expect(pdfTextContent.closest('details')).toBeNull();
    expect(screen.getByTestId('structured-body-section')).toHaveTextContent('#P1');
    expect(screen.getByTestId('structured-body-section')).toHaveTextContent('#P2');
    expect(screen.getByTestId('footnote-divider').tagName).toBe('HR');
    expect(screen.getByTestId('page-footnotes-section')).toHaveTextContent(
      '1VC funds typically invest through preferred equity.'
    );
    expect(screen.getByTestId('page-number-badge')).toHaveTextContent('5');

    // Switch theme -> night_ink, font -> wenkai, fontSize -> 18px
    fireEvent.change(screen.getByTestId('reader-theme-select'), {
      target: { value: 'night_ink' },
    });
    fireEvent.change(screen.getByTestId('reader-font-select'), {
      target: { value: 'wenkai' },
    });
    fireEvent.click(screen.getByTestId('reader-font-inc'));
    fireEvent.click(screen.getByTestId('reader-font-inc'));

    expect(readerShell).toHaveAttribute('data-reader-theme', 'night_ink');
    expect(readerShell).toHaveAttribute('data-reader-font', 'wenkai');
    expect(screen.getByTestId('reader-font-size-label')).toHaveTextContent('18px');
    expect(updateAppConfig).toHaveBeenCalled();
  });

  it('creates multi-color highlights & inline annotations on original (with KaTeX) and bilingual views, toggles clean view, reloads & links with SevenColumnNotes', async () => {
    const mdContent = [
      '# Section One',
      '',
      'Asymmetric information with $Y = C + I$ creates adverse selection in credit markets.',
    ].join('\n');

    await adapter.attachSourceToPaper('p001', {
      fileName: 'lemons_math.md',
      sourceType: 'md',
      bytes: Buffer.from(mdContent, 'utf8'),
    });

    const cachedTranslation: PaperFullTranslationCache = {
      schema_version: '1.2.0',
      paper_id: 'p001',
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'MockAI',
      model: 'mock-1',
      source_fingerprint: 'fp_m',
      translated_at: '2026-12-24T01:10:00.000Z',
      total_segments: 2,
      completed_segments: 2,
      is_complete: true,
      segments: [
        { index: 0, paragraphIndex: 1, source: '# Section One', translated: '第一节' },
        {
          index: 1,
          paragraphIndex: 2,
          source: 'Asymmetric information creates adverse selection in credit markets.',
          translated: '信贷市场中的信息不对称引发了逆向选择问题。',
        },
      ],
      full_translated_text: '第一节\n\n信贷市场中的信息不对称引发了逆向选择问题。',
      paragraph_variants: {
        'zh-CN::academic': {
          1: {
            paragraphIndex: 1,
            source: '# Section One',
            translated: '第一节',
            translated_at: '2026-12-24T01:10:00.000Z',
            style: 'academic',
            target_lang: 'zh-CN',
            model: 'mock-1',
          },
          2: {
            paragraphIndex: 2,
            source: 'Asymmetric information creates adverse selection in credit markets.',
            translated: '信贷市场中的信息不对称引发了逆向选择问题。',
            translated_at: '2026-12-24T01:10:00.000Z',
            style: 'academic',
            target_lang: 'zh-CN',
            model: 'mock-1',
          },
        },
      },
    };
    await adapter.savePaperTranslation('p001', cachedTranslation);

    const api = createWorkbenchApi(adapter);
    api.getPaperTranslation = async (paperId) => adapter.readPaperTranslation(paperId);
    const saveAnnSpy = vi.fn((id: string, ann: PaperAnnotationsFile) =>
      adapter.savePaperAnnotations(id, ann)
    );
    api.savePaperAnnotations = saveAnnSpy;
    setDesktopApiForTesting(api);

    const { unmount } = render(<App initialPage="workbench" />);
    await screen.findByTestId('workbench-page');

    const mdArticle = await screen.findByTestId('markdown-reader-content');
    const para2Body = mdArticle.querySelector(
      '[data-para-index="2"] [data-annotatable-body="true"]'
    ) as HTMLElement;
    expect(para2Body).not.toBeNull();
    // KaTeX mathml preserved in rich markdown
    expect(para2Body.querySelector('.katex-mathml')).not.toBeNull();

    // 1. Select "adverse selection" in original MD text and create mint highlight + linked note in key_findings
    fireEvent.click(screen.getByTestId('hl-color-btn-mint'));
    const selectionStub1 = {
      toString: () => 'adverse selection',
      anchorNode: para2Body,
    } as unknown as Selection;
    const selSpy = vi.spyOn(window, 'getSelection').mockReturnValue(selectionStub1);
    fireEvent.mouseUp(mdArticle);

    await screen.findByTestId('selection-popover-bar');
    fireEvent.click(screen.getByTestId('selection-annotate-btn'));
    fireEvent.change(screen.getByTestId('annotation-note-input'), {
      target: { value: '核心市场失灵机制' },
    });
    fireEvent.change(screen.getByTestId('annotation-link-field-select'), {
      target: { value: 'key_findings' },
    });
    fireEvent.click(screen.getByTestId('save-annotation-btn'));
    selSpy.mockRestore();

    // Verify <mark> rendered inside original text AND [批注] chip appeared in SevenColumnNotes
    await waitFor(() => {
      const mark = mdArticle.querySelector('mark[data-annotation-color="mint"]');
      expect(mark).not.toBeNull();
      expect(mark).toHaveTextContent('adverse selection');
      expect(screen.getByTestId('note-annotation-links-key_findings')).toHaveTextContent(
        'adverse selection'
      );
    });

    // 2. Wait for cached translation to load, then switch to bilingual view and create a lavender highlight on translated target text
    await waitFor(() => {
      expect(screen.getByTestId('reader-full-translate-btn')).toHaveTextContent('重译全文');
    });
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));
    const bilingualView = await screen.findByTestId('reader-bilingual-view');
    const targetBody = bilingualView.querySelector(
      '[data-annotation-target="bilingual_target"][data-para-index="2"] [data-annotatable-body="true"]'
    ) as HTMLElement;
    expect(targetBody).not.toBeNull();

    fireEvent.click(screen.getByTestId('hl-color-btn-lavender'));
    const selectionStub2 = {
      toString: () => '逆向选择问题',
      anchorNode: targetBody,
    } as unknown as Selection;
    const selSpy2 = vi.spyOn(window, 'getSelection').mockReturnValue(selectionStub2);
    fireEvent.mouseUp(bilingualView);
    await screen.findByTestId('selection-popover-bar');
    fireEvent.click(screen.getByTestId('selection-highlight-btn'));
    selSpy2.mockRestore();

    await waitFor(() => {
      const biMark = bilingualView.querySelector('mark[data-annotation-color="lavender"]');
      expect(biMark).not.toBeNull();
      expect(biMark).toHaveTextContent('逆向选择问题');
    });

    // 3. Clean-view toggle hides marks WITHOUT deleting persisted annotations
    await waitFor(async () => {
      const disk = await adapter.readPaperAnnotations('p001');
      expect(disk.items).toHaveLength(2);
    });
    const saveCallsBeforeClean = saveAnnSpy.mock.calls.length;
    fireEvent.click(screen.getByTestId('toggle-clean-view-btn'));
    expect(bilingualView.querySelectorAll('mark.paper-annotation-mark')).toHaveLength(0);
    expect(saveAnnSpy.mock.calls.length).toBe(saveCallsBeforeClean);
    await waitFor(async () => {
      const cfg = await adapter.readAppConfig();
      expect(cfg.reader_preferences?.showAnnotations).toBe(false);
    });
    const diskAnnotationsBeforeRestore = await adapter.readPaperAnnotations('p001');
    expect(diskAnnotationsBeforeRestore.items).toHaveLength(2);

    // Toggle back to show annotations
    fireEvent.click(screen.getByTestId('toggle-clean-view-btn'));
    expect(bilingualView.querySelectorAll('mark.paper-annotation-mark')).toHaveLength(1);

    // 4. Bidirectional linkage: click [批注] chip in SevenColumnNotes -> switches back to original & pulses mark
    const linkedAnnId = diskAnnotationsBeforeRestore.items[0]!.id;
    fireEvent.click(screen.getByTestId(`note-annotation-chip-${linkedAnnId}`));
    await waitFor(() => {
      const origArticle = screen.getByTestId('markdown-reader-content');
      const pulsedMark = origArticle.querySelector(
        `mark[data-annotation-id="${linkedAnnId}"].annotation-pulse`
      );
      expect(pulsedMark).not.toBeNull();
    });

    // Click reader annotation badge -> highlights right-side SevenColumnNotes column
    fireEvent.click(
      within(screen.getByTestId(`annotation-badge-${linkedAnnId}`)).getByText('核心市场失灵机制')
    );
    expect(screen.getByTestId('note-column-key_findings')).toHaveAttribute(
      'data-highlighted',
      'true'
    );

    // 5. Ensure serialized preference save (showAnnotations: true) settles on disk, then unmount & remount Workbench -> auto-restores annotations from disk
    await waitFor(async () => {
      const cfg = await adapter.readAppConfig();
      expect(cfg.reader_preferences?.showAnnotations).toBe(true);
    });
    unmount();
    render(<App initialPage="workbench" />);
    const restoredMd = await screen.findByTestId('markdown-reader-content');
    await waitFor(() => {
      expect(restoredMd.querySelector('mark[data-annotation-color="mint"]')).toHaveTextContent(
        'adverse selection'
      );
    });
  });

  it('enforces night_ink contrast tokens and supports annotating single-page bilingual fallback rows', async () => {
    const tokensCss = await fs.readFile(
      path.resolve(__dirname, '../src/styles/tokens.css'),
      'utf8'
    );
    const workbenchCss = await fs.readFile(
      path.resolve(__dirname, '../src/styles/workbench.css'),
      'utf8'
    );
    expect(tokensCss).toContain('--reader-accent-fg: #11161e');
    expect(tokensCss).toContain('--reader-warning-text: #fbbf24');
    expect(tokensCss).toContain('--reader-accent-fg: #ffffff');
    expect(tokensCss).toContain('--reader-warning-text: #9a5514');
    expect(workbenchCss).toContain('var(--reader-accent-fg');
    expect(workbenchCss).toContain('var(--reader-warning-text');

    const bundle = createPdfStructuredBundle();
    const pageOnlyCache: PaperFullTranslationCache = {
      schema_version: '1.2.0',
      paper_id: 'p_r6_pdf',
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'MockAI',
      model: 'mock-1',
      source_fingerprint: 'fp_page',
      translated_at: '2026-12-24T01:15:00.000Z',
      total_segments: 0,
      completed_segments: 0,
      is_complete: false,
      segments: [],
      full_translated_text: '',
      page_translations: {
        1: {
          pageNumber: 1,
          source: 'We assemble investment-level data from PitchBook.',
          translated: '我们整理了来自 PitchBook 的投资级数据。',
          translated_at: '2026-12-24T01:15:00.000Z',
          provider: 'MockAI',
          model: 'mock-1',
          style: 'academic',
        },
      },
    };

    const savePaperAnnotations = vi.fn(async (_id: string, f: PaperAnnotationsFile) => f);
    setDesktopApiForTesting({
      getPaperTranslation: async () => pageOnlyCache,
      getPaperAnnotations: async () => createEmptyAnnotationsFile('p_r6_pdf'),
      savePaperAnnotations,
      writeClipboardText: async () => undefined,
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={null}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={2}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('reader-mode-bilingual')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));

    const pageRow = await screen.findByTestId('bilingual-page-row');
    const sourceBody = pageRow.querySelector(
      '[data-annotation-target="bilingual_source"] [data-annotatable-body="true"]'
    ) as HTMLElement;
    const targetBody = pageRow.querySelector(
      '[data-annotation-target="bilingual_target"] [data-annotatable-body="true"]'
    ) as HTMLElement;
    expect(sourceBody).not.toBeNull();
    expect(targetBody).not.toBeNull();

    // Highlight in bilingual_source
    const sel1 = { toString: () => 'PitchBook', anchorNode: sourceBody } as unknown as Selection;
    const spy1 = vi.spyOn(window, 'getSelection').mockReturnValue(sel1);
    fireEvent.mouseUp(pageRow);
    await screen.findByTestId('selection-popover-bar');
    fireEvent.click(screen.getByTestId('selection-highlight-btn'));
    spy1.mockRestore();

    // Highlight in bilingual_target
    const sel2 = { toString: () => '投资级数据', anchorNode: targetBody } as unknown as Selection;
    const spy2 = vi.spyOn(window, 'getSelection').mockReturnValue(sel2);
    fireEvent.mouseUp(pageRow);
    await screen.findByTestId('selection-popover-bar');
    fireEvent.click(screen.getByTestId('selection-highlight-btn'));
    spy2.mockRestore();

    await waitFor(() => {
      const marks = pageRow.querySelectorAll('mark.paper-annotation-mark');
      expect(marks).toHaveLength(2);
      expect(marks[0]).toHaveTextContent('PitchBook');
      expect(marks[1]).toHaveTextContent('投资级数据');
    });
    expect(savePaperAnnotations).toHaveBeenCalledTimes(2);
  });
});
