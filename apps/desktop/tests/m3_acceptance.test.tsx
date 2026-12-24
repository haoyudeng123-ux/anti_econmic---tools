// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CORE_NOTE_FIELD_KEYS,
  ECONOMICS_PRESET_DATA,
  computePeriodStats,
  createEmptyUserNotes,
  type PaperBundle,
  type ReportPeriodType,
} from '@anti-economic/core';
import { bootstrapUserData, type FsStorageAdapter } from '@anti-economic/storage-node';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMinimalPdfBuffer } from '../../../packages/core/tests/fixtures/minimal-pdf-builder.js';
import { App } from '../src/App.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function createRealBackedMockApi(
  adapter: FsStorageAdapter,
  spies?: {
    onUpdateReadingPlan?: (plan: unknown) => void;
    onImportPaper?: (input: unknown) => void;
    getPathForFileImpl?: (file: File) => string;
  }
): AntiEconomicDesktopApi {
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
    throw new Error('Not expected in M3 acceptance test');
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
      spies?.onUpdateReadingPlan?.(plan);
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
    importPaper: (input) => {
      spies?.onImportPaper?.(input);
      return adapter.importPaper(input);
    },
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
    generateSinglePaperFeedback: unused,
    generateRollingBatchReport: unused,
    generateKnowledgeClusters: unused,
    generatePeriodReview: unused,
    buildFallbackPrompt: unused,
    parseFallbackResponse: unused,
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
    pickPaperFile: async () => ({ canceled: true }),
    getPathForFile: spies?.getPathForFileImpl ?? (() => ''),
    writeClipboardText: async () => undefined,
    openSafeExternal: async () => undefined,
    showNotification: async () => undefined,
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
      friendShareReady: true,
      registeredTranslators: [],
    }),
    exportSanitizedNotePackage: unused,
    onBeforeQuitFlush: () => () => undefined,
  };
}

function toStrictArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function attachArrayBuffer(file: File, bytes: Uint8Array): File {
  const ab = toStrictArrayBuffer(bytes);
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => ab,
  });
  return file;
}

describe('M3 Acceptance: 2:3 Overview, Dual-Ring, Plan Timeline, Drag-Drop Import & Library', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m3-acc-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
    setDesktopApiForTesting(createRealBackedMockApi(adapter));
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('renders accurate dual-ring percentages, three circles, continue-reading fallback & missing columns navigation', async () => {
    // 1. Seed 2 completed papers (p001, p004) and 1 partially filled unread paper (p009 at 5/7)
    for (const pid of ['p001', 'p004']) {
      const n = createEmptyUserNotes();
      for (const k of CORE_NOTE_FIELD_KEYS) {
        n[k] = `Completed ${k}`;
      }
      n.no_other_supplement = true;
      await adapter.saveUserNotes(pid, n);
    }
    // p001 opened most recently (even though it's already read)
    await adapter.markPaperOpened('p009', '2026-12-23T09:00:00.000Z');
    await adapter.markPaperOpened('p001', '2026-12-23T12:00:00.000Z');

    const p9Notes = createEmptyUserNotes();
    p9Notes.basic_info = 'Banerjee & Duflo (2007), JEP';
    p9Notes.research_question = '极度贫困家庭如何做消费与生产决策？';
    p9Notes.marginal_contribution = '13国微观入户调研打破刻板印象';
    p9Notes.mechanism_or_identification = '跨国微观调查描述性统计与约束分析';
    p9Notes.no_other_supplement = true;
    await adapter.saveUserNotes('p009', p9Notes);

    render(<App />);
    await screen.findByTestId('overview-page');

    // Dual-ring gauge reflects 2/10 (20%)
    const gauge = screen.getByTestId('dual-ring-gauge');
    expect(gauge).toHaveTextContent('20% 完成');
    expect(gauge).toHaveTextContent('2/10');
    expect(gauge).toHaveTextContent('外环 · 书目完读率 (20%)');

    // Three circles: 10 total / 2 read / 8 unread
    expect(screen.getByTestId('circle-filter-all')).toHaveTextContent('10');
    expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('2');
    expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('8');

    // Continue reading selects latest opened (p001 Radford 1945)
    expect(screen.getByTestId('continue-reading-title')).toHaveTextContent('战俘营里的经济组织');
    expect(screen.getByTestId('continue-reading-card')).toHaveTextContent('最近打开');

    // Lower zone missing card selects latest opened UNREAD paper (p009) and shows exact 5/7 missing text
    expect(screen.getByTestId('missing-paper-title')).toHaveTextContent('穷人的经济生活');
    expect(screen.getByTestId('missing-columns-summary')).toHaveTextContent(
      '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
    );

    // Clicking missing-columns-card opens Workbench with p009 selected
    fireEvent.click(screen.getByTestId('missing-columns-card'));
    const wb = await screen.findByTestId('workbench-page');
    expect(wb).toHaveTextContent('穷人的经济生活');

    // Return to Overview, verify all 3 circles navigate to LibraryPage with exact filter counts (10 / 2 / 8)
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');

    fireEvent.click(screen.getByTestId('circle-filter-read'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-read')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(2);

    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('circle-filter-unread'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-unread')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(8);

    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('circle-filter-all'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(10);

    // Verify 7-route navigation and sidebar collapse
    fireEvent.click(screen.getByRole('button', { name: '折叠导航栏' }));
    expect(screen.getByRole('button', { name: '展开导航栏' })).toBeInTheDocument();
    for (const [navId, pageId] of [
      ['nav-connections', 'connections-page'],
      ['nav-discover', 'discover-page'],
      ['nav-reports', 'reports-page'],
      ['nav-settings', 'settings-page'],
      ['nav-workbench', 'workbench-page'],
      ['nav-library', 'library-page'],
      ['nav-overview', 'overview-page'],
    ] as const) {
      fireEvent.click(screen.getByTestId(navId));
      await screen.findByTestId(pageId);
    }
  });

  it('allows editing and saving the personal reading plan timeline via plan update IPC', async () => {
    const planSpy = vi.fn();
    setDesktopApiForTesting(createRealBackedMockApi(adapter, { onUpdateReadingPlan: planSpy }));

    render(<App />);
    await screen.findByTestId('overview-page');

    const planCard = screen.getByTestId('reading-plan-card');
    fireEvent.click(within(planCard).getByRole('button', { name: '调整计划' }));

    fireEvent.change(screen.getByLabelText('计划名称'), {
      target: { value: '大一下经济学经典精读计划' },
    });
    fireEvent.change(screen.getByLabelText('目标精读篇数'), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByLabelText('每周目标时长（分钟）'), {
      target: { value: '240' },
    });

    fireEvent.click(within(planCard).getByRole('button', { name: '保存计划' }));

    await waitFor(() => {
      expect(planSpy).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.getByTestId('reading-plan-card')).toHaveTextContent('大一下经济学经典精读计划');
    });
    expect(screen.getByTestId('reading-plan-card')).toHaveTextContent('0 / 12 篇');
    expect(screen.getByTestId('reading-plan-card')).toHaveTextContent('240 分钟');
    expect(screen.getByTestId('dual-ring-gauge')).toHaveTextContent('已投入 0 / 240 分钟');

    const persistedPlan = await adapter.readReadingPlan();
    expect(persistedPlan.title).toBe('大一下经济学经典精读计划');
    expect(persistedPlan.targetPapers).toBe(12);
    expect(persistedPlan.weeklyTargetMinutes).toBe(240);
  });

  it('imports PDF, MD (Ye Tan 1998), and TXT via drag-and-drop and increments three-circle total count', async () => {
    const importSpy = vi.fn();
    setDesktopApiForTesting(createRealBackedMockApi(adapter, { onImportPaper: importSpy }));

    render(<App />);
    await screen.findByTestId('overview-page');
    expect(screen.getByTestId('circle-filter-all')).toHaveTextContent('10');

    const pdfBytes = buildMinimalPdfBuffer([{ lines: ['Minimum Wage Empirical Paper'] }]);
    const yeTanMdBytes = new Uint8Array(
      await fs.readFile(
        path.resolve(__dirname, '../../../packages/core/tests/fixtures/ye_tan_1998.md')
      )
    );
    const txtBytes = new TextEncoder().encode('经济学笔记测试原文 TXT 内容');

    const cases = [
      {
        file: attachArrayBuffer(
          new File([toStrictArrayBuffer(pdfBytes)], 'card_krueger_sample.pdf', {
            type: 'application/pdf',
          }),
          pdfBytes
        ),
        title: 'Sample Empirical PDF',
        author: 'Test Author',
        year: '2026',
        expectedId: 'p011',
        expectedTotal: '11',
      },
      {
        file: attachArrayBuffer(
          new File([toStrictArrayBuffer(yeTanMdBytes)], 'ye_tan_1998.md', {
            type: 'text/markdown',
          }),
          yeTanMdBytes
        ),
        title: '“中国经济学”寻根',
        author: '叶坦',
        year: '1998',
        expectedId: 'p012',
        expectedTotal: '12',
      },
      {
        file: attachArrayBuffer(
          new File([toStrictArrayBuffer(txtBytes)], 'notes_2025.txt', { type: 'text/plain' }),
          txtBytes
        ),
        title: 'TXT 随笔文献',
        author: '张三',
        year: '2025',
        expectedId: 'p013',
        expectedTotal: '13',
      },
    ];

    for (const c of cases) {
      const dropzone = screen.getByTestId('import-dropzone');
      fireEvent.drop(dropzone, { dataTransfer: { files: [c.file] } });

      const modal = await screen.findByRole('dialog', { name: '导入本地文献' });
      fireEvent.change(within(modal).getByLabelText('论文标题 *'), {
        target: { value: c.title },
      });
      fireEvent.change(within(modal).getByLabelText('作者 *'), {
        target: { value: c.author },
      });
      fireEvent.change(within(modal).getByLabelText('年份 *'), {
        target: { value: c.year },
      });
      fireEvent.click(screen.getByTestId('confirm-import-paper-btn'));

      await screen.findByTestId('workbench-page');

      // Navigate back to Overview and verify total circle count incremented
      fireEvent.click(screen.getByTestId('nav-overview'));
      await screen.findByTestId('overview-page');
      expect(screen.getByTestId('circle-filter-all')).toHaveTextContent(c.expectedTotal);

      const bundle = await adapter.getPaperBundle(c.expectedId);
      expect(bundle.meta.source_rel_path).toBe(`source/${c.file.name}`);
    }

    expect(importSpy).toHaveBeenCalledTimes(3);
  });

  it('supports tier/tag/search filtering in LibraryPage and displays Ye Tan 1998 alongside 10 presets', async () => {
    const yeTanMdBytes = new Uint8Array(
      await fs.readFile(
        path.resolve(__dirname, '../../../packages/core/tests/fixtures/ye_tan_1998.md')
      )
    );
    await adapter.importPaper({
      title: 'Tracing the Roots of Chinese Economics',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      journal: '《中国社会科学》',
      tags: ['中国经济学', '经济思想史'],
      sourceFile: {
        fileName: 'ye_tan_1998.md',
        bytes: yeTanMdBytes,
        sourceType: 'md',
      },
    });

    render(<App initialPage="library" />);
    await screen.findByTestId('library-page');

    // All 11 papers shown (10 presets + Ye Tan 1998)
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(11);
    const yeTanCard = screen.getByTestId('library-card-p011');
    expect(yeTanCard).toHaveTextContent('“中国经济学”寻根');
    expect(yeTanCard).toHaveTextContent('MD 原文已导入');
    expect(yeTanCard).toHaveTextContent('0/7 栏已完成');

    // Search by Chinese title / author
    const searchInput = screen.getByTestId('library-search-input');
    fireEvent.change(searchInput, { target: { value: '叶坦' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(1);
    expect(screen.getByTestId('library-card-p011')).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: '' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(11);

    // Filter by tag
    const tagSelect = screen.getByLabelText('按标签筛选');
    fireEvent.change(tagSelect, { target: { value: '因果推断' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(1);
    expect(screen.getByTestId('library-card-p007')).toBeInTheDocument();
    fireEvent.change(tagSelect, { target: { value: 'all' } });

    // Filter by tier dropdown: selecting the first tier (zero-math intuition -> Radford, Hayek, Coase) MUST yield 3 papers
    const tierSelect = screen.getByLabelText('按梯度分层筛选') as HTMLSelectElement;
    const firstTierOption = tierSelect.options[1]!;
    fireEvent.change(tierSelect, { target: { value: firstTierOption.value } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(3);
  });

  it('verifies offline pdfjs/dist-electron build artifacts and Electron security settings', async () => {
    const desktopRoot = path.resolve(__dirname, '..');

    // 1. Verify dist/pdfjs offline bundle
    const pdfjsDir = path.join(desktopRoot, 'dist', 'pdfjs');
    const workerStat = await fs.stat(path.join(pdfjsDir, 'pdf.worker.min.mjs'));
    expect(workerStat.isFile()).toBe(true);
    expect(workerStat.size).toBeGreaterThan(10_000);

    const cmaps = await fs.readdir(path.join(pdfjsDir, 'cmaps'));
    expect(cmaps.some((f) => f.endsWith('.bcmap'))).toBe(true);

    const stdFonts = await fs.readdir(path.join(pdfjsDir, 'standard_fonts'));
    expect(stdFonts.length).toBeGreaterThan(5);

    // Verify dist/index.html uses relative ./ paths
    const distHtml = await fs.readFile(path.join(desktopRoot, 'dist', 'index.html'), 'utf8');
    expect(distHtml).toContain('./assets/');
    expect(distHtml).not.toMatch(/https?:\/\//i);

    // 2. Verify dist-electron/main.cjs and preload.cjs
    const mainCjsStat = await fs.stat(path.join(desktopRoot, 'dist-electron', 'main.cjs'));
    const preloadCjsStat = await fs.stat(path.join(desktopRoot, 'dist-electron', 'preload.cjs'));
    expect(mainCjsStat.isFile()).toBe(true);
    expect(preloadCjsStat.isFile()).toBe(true);

    // 3. Verify electron/main.ts enforces sandbox, contextIsolation, nodeIntegration:false & permission denial
    const mainTs = await fs.readFile(path.join(desktopRoot, 'electron', 'main.ts'), 'utf8');
    expect(mainTs).toContain('contextIsolation: true');
    expect(mainTs).toContain('nodeIntegration: false');
    expect(mainTs).toContain('sandbox: true');
    expect(mainTs).toContain('webSecurity: true');
    expect(mainTs).toContain('allowRunningInsecureContent: false');
    expect(mainTs).toContain("'geolocation'");
    expect(mainTs).toContain('setPermissionRequestHandler');
    expect(mainTs).toContain('setPermissionCheckHandler');
  });
});
