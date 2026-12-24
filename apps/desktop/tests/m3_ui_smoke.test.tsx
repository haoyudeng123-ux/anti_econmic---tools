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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function createRealBackedMockDesktopApi(
  adapter: FsStorageAdapter,
  options?: { getPathForFileImpl?: (file: File) => string }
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

  const notUsed = () => {
    throw new Error('Not invoked in M3 smoke test');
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
      const next = { ...curr, ...patch };
      await adapter.writeAppConfig(next);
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
    testAiConnection: notUsed,
    listOllamaModels: notUsed,
    generateSinglePaperFeedback: notUsed,
    generateRollingBatchReport: notUsed,
    generateKnowledgeClusters: notUsed,
    generatePeriodReview: notUsed,
    buildFallbackPrompt: notUsed,
    parseFallbackResponse: notUsed,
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
    getPathForFile: options?.getPathForFileImpl ?? (() => ''),
    writeClipboardText: async () => undefined,
    openSafeExternal: async () => undefined,
    showNotification: async () => undefined,
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
      friendShareReady: true,
      registeredTranslators: [],
    }),
    exportSanitizedNotePackage: notUsed,
    onBeforeQuitFlush: () => () => undefined,
  };
}

describe('M3 Desktop Shell, 2:3 Overview & Library UI Smoke Tests', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m3-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
    setDesktopApiForTesting(createRealBackedMockDesktopApi(adapter));
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('renders 2:3 overview with 10 preset papers, dual-ring gauge, three circles, and Radford(1945) fallback selection', async () => {
    render(<App />);

    await screen.findByTestId('overview-page');

    expect(screen.getByTestId('overview-grid-2-3')).toBeInTheDocument();
    expect(screen.getByTestId('overview-upper-zone')).toBeInTheDocument();
    expect(screen.getByTestId('overview-lower-zone')).toBeInTheDocument();
    expect(screen.getByTestId('dual-ring-gauge')).toBeInTheDocument();

    // Three circle counts: 10 total, 0 read, 10 unread
    expect(screen.getByTestId('circle-filter-all')).toHaveTextContent('10');
    expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('0');
    expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('10');

    // Initial fallback selection for both "continue reading" and "missing columns" is suggested_order === 1 (Radford 1945)
    expect(screen.getByTestId('continue-reading-title')).toHaveTextContent('战俘营里的经济组织');
    expect(screen.getByTestId('missing-paper-title')).toHaveTextContent('战俘营里的经济组织');
    expect(screen.getByTestId('missing-columns-summary')).toHaveTextContent(
      '0/7 栏已完成（需≥4栏且含第4/5/6栏≥2项），还差：基本信息、研究问题、边际贡献、核心机制/识别策略、核心结论、我的批判与疑问、其他'
    );
  });

  it('navigates from all three circles to LibraryPage with exact filter states and supports search', async () => {
    // Mark p001 read, and p002 partially completed (5/7)
    const p1Notes = createEmptyUserNotes();
    for (const k of CORE_NOTE_FIELD_KEYS) {
      p1Notes[k] = '已填写内容';
    }
    p1Notes.no_other_supplement = true;
    await adapter.saveUserNotes('p001', p1Notes);

    const p2Notes = createEmptyUserNotes();
    p2Notes.basic_info = 'Akerlof 1970';
    p2Notes.research_question = '信息不对称如何导致市场萎缩？';
    p2Notes.marginal_contribution = '提出逆向选择模型';
    p2Notes.mechanism_or_identification = '二手车质量分布与价格螺旋';
    p2Notes.no_other_supplement = true;
    await adapter.saveUserNotes('p002', p2Notes);
    await adapter.markPaperOpened('p002');

    render(<App />);
    await screen.findByTestId('overview-page');

    expect(screen.getByTestId('circle-filter-all')).toHaveTextContent('10');
    expect(screen.getByTestId('circle-filter-read')).toHaveTextContent('1');
    expect(screen.getByTestId('circle-filter-unread')).toHaveTextContent('9');

    // Lower zone missing paper prefers recently opened unread paper (p002) and shows exact 5/7 missing summary
    expect(screen.getByTestId('missing-paper-title')).toHaveTextContent('知识在社会中的运用');
    expect(screen.getByTestId('missing-columns-summary')).toHaveTextContent(
      '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
    );

    // 1. Click "已读" circle -> LibraryPage active tab = read, 1 card shown
    fireEvent.click(screen.getByTestId('circle-filter-read'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-read')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(1);
    expect(screen.getByTestId('library-card-p001')).toBeInTheDocument();

    // 2. Back to Overview, click "未读" circle -> LibraryPage active tab = unread, 9 cards shown
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('circle-filter-unread'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-unread')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(9);

    // 3. Back to Overview, click "总篇数" circle -> LibraryPage active tab = all, 10 cards shown
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('circle-filter-all'));
    await screen.findByTestId('library-page');
    expect(screen.getByTestId('library-tab-all')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(10);

    // 4. Search filters dynamically
    fireEvent.change(screen.getByTestId('library-search-input'), {
      target: { value: 'Akerlof' },
    });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(1);
    expect(screen.getByTestId('library-card-p004')).toBeInTheDocument();

    // 5. Tier filter matches real preset tier_code values
    fireEvent.change(screen.getByTestId('library-search-input'), {
      target: { value: '' },
    });
    const tierSelect = screen.getByLabelText('按梯度分层筛选');
    fireEvent.change(tierSelect, { target: { value: 'intuition' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(3);
    fireEvent.change(tierSelect, { target: { value: 'micro_mechanism' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(2);
    fireEvent.change(tierSelect, { target: { value: 'empirical' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(2);
    fireEvent.change(tierSelect, { target: { value: 'macro_dev' } });
    expect(screen.getAllByTestId(/^library-card-/)).toHaveLength(3);
  });

  it('has generated valid icon assets in build/ (icon.svg, icon.png, icon.ico)', async () => {
    const repoRoot = path.resolve(__dirname, '..', '..', '..');
    const svg = await fs.readFile(path.join(repoRoot, 'build', 'icon.svg'), 'utf8');
    expect(svg).toContain('econ');
    expect(svg).toContain('#FFFFFF');

    const png = await fs.readFile(path.join(repoRoot, 'build', 'icon.png'));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    // macOS electron-builder requires PNG icons to be at least 512x512 for .icns conversion
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(512);
    expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(512);

    const ico = await fs.readFile(path.join(repoRoot, 'build', 'icon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(1);
    // 0 in ICONDIRENTRY width/height encodes 256px (standard max ICO dimension)
    expect(ico[6]).toBe(0);
    expect(ico[7]).toBe(0);
  });

  it('supports drag-and-drop import (ArrayBuffer fallback + webUtils path) creating independent per-paper directory', async () => {
    const sampleMdPath = path.join(tmpDir, 'ye_tan_1998.md');
    await fs.writeFile(sampleMdPath, '# 中国经济学寻根\n\n叶坦 (1998) 研究中国经济思想史。', 'utf8');

    const getPathForFileSpy = vi.fn(() => '');

    setDesktopApiForTesting(
      createRealBackedMockDesktopApi(adapter, {
        getPathForFileImpl: getPathForFileSpy,
      })
    );

    render(<App />);
    await screen.findByTestId('overview-page');

    const dropzone = screen.getByTestId('import-dropzone');
    const mdContent = '# 中国经济学寻根\n\n本文探讨中国经济学的历史渊源。';
    const file = new File([mdContent], 'ye_tan_1998_chinese_economics.md', {
      type: 'text/markdown',
    });
    // Ensure arrayBuffer() works reliably across jsdom versions
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode(mdContent).buffer,
    });

    fireEvent.drop(dropzone, {
      dataTransfer: {
        files: [file],
      },
    });

    // Import modal opens
    const confirmBtn = await screen.findByTestId('confirm-import-paper-btn');
    expect(getPathForFileSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(confirmBtn);

    // Navigates to Workbench slot and creates p011 directory on disk
    await screen.findByTestId('workbench-page');

    await waitFor(async () => {
      const b = await adapter.getPaperBundle('p011');
      expect(b.meta.last_opened_at).not.toBeNull();
    });

    const papers = await adapter.listPapers();
    expect(papers).toHaveLength(11);
    const imported = papers.find((p) => p.paper_id === 'p011');
    expect(imported).toBeDefined();
    expect(imported?.has_source).toBe(true);
    expect(imported?.source_type).toBe('md');

    const paperDir = path.join(tmpDir, 'papers', imported!.dir_name);
    const sourceStat = await fs.stat(path.join(paperDir, 'source', 'ye_tan_1998_chinese_economics.md'));
    expect(sourceStat.isFile()).toBe(true);
    const bundle = await adapter.getPaperBundle('p011');
    expect(bundle.extractedText?.fullText).toContain('中国经济学寻根');
  });

  it('switches cleanly across all 7 navigation routes and supports collapsible sidebar', async () => {
    render(<App />);
    await screen.findByTestId('overview-page');

    const collapseBtn = screen.getByRole('button', { name: '折叠导航栏' });
    fireEvent.click(collapseBtn);
    expect(screen.getByRole('button', { name: '展开导航栏' })).toBeInTheDocument();

    const routeExpectations: Array<[string, string]> = [
      ['nav-library', 'library-page'],
      ['nav-workbench', 'workbench-page'],
      ['nav-connections', 'connections-page'],
      ['nav-discover', 'discover-page'],
      ['nav-reports', 'reports-page'],
      ['nav-settings', 'settings-page'],
      ['nav-overview', 'overview-page'],
    ];

    for (const [navTestId, pageTestId] of routeExpectations) {
      fireEvent.click(screen.getByTestId(navTestId));
      await waitFor(() => {
        expect(screen.getByTestId(pageTestId)).toBeInTheDocument();
      });
    }
  });
});
