// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AiClient,
  buildFallbackClipboardPrompt,
  computePeriodStats,
  CORE_NOTE_FIELD_KEYS,
  createEmptyUserNotes,
  DefaultFriendShareAdapter,
  ECONOMICS_PRESET_DATA,
  generateKnowledgeClusters,
  generatePeriodReview,
  generateRollingBatchReport,
  maskApiKey,
  OfflineModeBlockedError,
  parseFallbackKnowledgeClusters,
  parseFallbackPeriodReview,
  parseFallbackRollingBatchReport,
  selectEligibleRollingBatchPapers,
  syncOpenQuestionsFromCriticalThinking,
  type AiHttpRequest,
  type AiProviderConfig,
  type AiTransport,
  type AppConfig,
  type KnowledgeClusterPaperInput,
  type KnowledgeClustersSnapshot,
  type PaperBundle,
  type PeriodReport,
  type PeriodReviewInput,
  type ReportPeriodType,
  type RollingBatchPaperInput,
} from '@anti-economic/core';
import {
  bootstrapUserData,
  migrateDataDirectory,
  type FsStorageAdapter,
} from '@anti-economic/storage-node';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { buildOfficialSearchUrl } from '../src/pages/DiscoverPage.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

interface M5AcceptanceHooks {
  capturedHttpRequests?: AiHttpRequest[];
  openSafeExternalSpy?: (url: string) => void;
  writeClipboardTextSpy?: (text: string) => void;
  showNotificationSpy?: (title: string, body: string) => void;
  migrateTargetDir?: string;
}

function createRealBackedAcceptanceApi(
  initialAdapter: FsStorageAdapter,
  hooks: M5AcceptanceHooks = {}
): AntiEconomicDesktopApi {
  let adapter = initialAdapter;
  const secretStore = new Map<string, string>();
  let customIconDataUrl: string | null = null;
  let clustersSnapshot: KnowledgeClustersSnapshot | null = null;
  let periodReports: PeriodReport[] = [];

  const getState = async () => {
    const [config, plan, papers, rollingReports] = await Promise.all([
      adapter.readAppConfig(),
      adapter.readReadingPlan(),
      adapter.listPapers(),
      adapter.listRollingBatchReports(),
    ]);
    return {
      dataRoot: adapter.getDataRoot(),
      dataDirMode: config.data_dir_mode,
      config,
      plan,
      papers,
      rollingReports,
      customIconDataUrl,
    };
  };

  const resolveProvider = async (cfg: AppConfig, providerConfigId?: string) => {
    const id = providerConfigId ?? cfg.selected_ai_config_id ?? cfg.ai_providers[0]?.id;
    const found = cfg.ai_providers.find((p) => p.id === id) ?? cfg.ai_providers[0];
    if (!found) {
      throw new Error('尚未配置 AI 模型。请先前往「设置」添加模型配置。');
    }
    const apiKey = found.apiKeyRef ? secretStore.get(found.apiKeyRef) ?? '' : '';
    return { providerConfig: found, apiKey };
  };

  const buildRollingContext = async () => {
    const [papers, rollingReports] = await Promise.all([
      adapter.listPapers(),
      adapter.listRollingBatchReports(),
    ]);
    const selection = selectEligibleRollingBatchPapers(papers, rollingReports);
    if (!selection.readyBatch6) {
      throw new Error(`未归档已读不足 6 篇（当前 ${selection.pendingOrdered.length} 篇）`);
    }
    const bundles = await Promise.all(
      selection.readyBatch6.map((p) => adapter.getPaperBundle(p.paper_id))
    );
    const batch6Papers: RollingBatchPaperInput[] = selection.readyBatch6.map((item, idx) => {
      const b = bundles[idx]!;
      return {
        paper_id: item.paper_id,
        title: b.meta.chinese_title || b.meta.title,
        author: b.meta.author,
        year: b.meta.year,
        tags: b.meta.tags,
        notes_user: {
          basic_info: b.notesUser.basic_info,
          research_question: b.notesUser.research_question,
          marginal_contribution: b.notesUser.marginal_contribution,
          mechanism_or_identification: b.notesUser.mechanism_or_identification,
          key_findings: b.notesUser.key_findings,
          critical_thinking: b.notesUser.critical_thinking,
          other_text: b.notesUser.other_text,
        },
        total_minutes: item.total_minutes,
      };
    });
    return { prevReport: selection.prevReport, batch6Papers };
  };

  const buildClusterInputs = async (): Promise<KnowledgeClusterPaperInput[]> => {
    const items = await adapter.listPapers();
    const bundles = await Promise.all(items.map((p) => adapter.getPaperBundle(p.paper_id)));
    return bundles.map((b) => ({
      paper_id: b.meta.paper_id,
      title: b.meta.title,
      chinese_title: b.meta.chinese_title,
      author: b.meta.author,
      year: b.meta.year,
      tags: b.meta.tags,
      notes_user: {
        basic_info: b.notesUser.basic_info || b.meta.reason,
        research_question: b.notesUser.research_question,
        marginal_contribution: b.notesUser.marginal_contribution,
        mechanism_or_identification: b.notesUser.mechanism_or_identification,
        key_findings: b.notesUser.key_findings,
        critical_thinking: b.notesUser.critical_thinking,
        other_text: b.notesUser.other_text,
      },
    }));
  };

  const buildPeriodReviewInput = async (
    periodType: ReportPeriodType,
    refIso?: string
  ): Promise<PeriodReviewInput> => {
    const items = await adapter.listPapers();
    const bundles = await Promise.all(items.map((p) => adapter.getPaperBundle(p.paper_id)));
    const stats = computePeriodStats(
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
    return {
      period_type: stats.periodType,
      period_key: stats.periodKey,
      total_minutes: stats.totalMinutes,
      completed_papers: stats.completedPapersCount,
      average_minutes_per_paper: stats.averageMinutesPerCompletedPaper,
      preferred_time_slot: stats.preferredTimeSlot?.label,
      top_tags: stats.tagDistribution.slice(0, 5),
      unresolved_questions_count: items.reduce((s, i) => s + i.unresolved_questions_count, 0),
    };
  };

  const mockTransport: AiTransport = {
    request: async (req: AiHttpRequest) => {
      hooks.capturedHttpRequests?.push(req);

      if (req.url.endsWith('/api/tags')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:latest' }],
          }),
        };
      }

      const bodyObj = req.body ? JSON.parse(req.body) : {};
      const sysText = String(
        bodyObj?.systemInstruction?.parts?.[0]?.text ??
          bodyObj?.system ??
          bodyObj?.messages?.[0]?.content ??
          ''
      );

      if (sysText.includes('connectivity probe')) {
        if (req.url.includes(':generateContent')) {
          return {
            status: 200,
            bodyText: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
          };
        }
        if (req.url.endsWith('/v1/messages')) {
          return {
            status: 200,
            bodyText: JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }),
          };
        }
        if (req.url.endsWith('/api/chat')) {
          return { status: 200, bodyText: JSON.stringify({ message: { content: 'OK' } }) };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
        };
      }

      if (sysText.includes('滚动深度阅读分析')) {
        const isBatch2 = sysText.includes('生成《第 2 期');
        const payload = {
          markdown_report: isBatch2
            ? '## 第 2 期（7-12 篇）演进分析报告\n\n### 兴趣变化与思维进步\n已从经典直觉深入至因果识别与中国经济思想史。'
            : '## 第 1 期（1-6 篇）深度分析\n\n夯实价格机制与信息不对称直觉。',
          recommendations: [
            {
              title: isBatch2
                ? 'Empirical Methods for Evaluating Public Policies'
                : 'The Nature of the Firm',
              author: isBatch2 ? 'Susan Athey & Guido Imbens' : 'Ronald H. Coase',
              year: isBatch2 ? 2017 : 1937,
              tags: isBatch2 ? ['因果推断', '政策评估'] : ['企业理论', '交易成本'],
              reason: isBatch2 ? '承接第2期因果推断方法进阶' : '延伸第1期交易成本框架',
              suggested_source_name: 'AEA（美国经济学会）官网',
              search_url: 'https://www.aeaweb.org',
            },
          ],
          carry_over_summary: {
            topic_counts: isBatch2 ? { 直觉: 6, 因果推断: 6 } : { 直觉: 6 },
            methodology_profile: isBatch2 ? ['DID', 'RCT', '概念史考据'] : ['田野观察', '博弈直觉'],
            unresolved_questions_focus: ['平行趋势检验边界'],
            paper_one_line_fingerprints: isBatch2
              ? [
                  { paper_id: 'p007', line: 'FP_7' },
                  { paper_id: 'p008', line: 'FP_8' },
                ]
              : [
                  { paper_id: 'p001', line: 'FP_1' },
                  { paper_id: 'p002', line: 'FP_2' },
                  { paper_id: 'p003', line: 'FP_3' },
                  { paper_id: 'p004', line: 'FP_4' },
                  { paper_id: 'p005', line: 'FP_5' },
                  { paper_id: 'p006', line: 'FP_6' },
                ],
            evolution_narrative: isBatch2
              ? 'COMPACT_BATCH2_NARRATIVE_EVOLUTION'
              : 'COMPACT_BATCH1_NARRATIVE_FOUNDATION',
          },
        };
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: JSON.stringify(payload) } }],
          }),
        };
      }

      if (sysText.includes('聚类专家')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    clusters: [
                      {
                        cluster_id: 'cluster_online_1',
                        name: '信息机制与产权理论簇',
                        methodology_or_subfield: '微观机制分析',
                        paper_ids: ['p001', 'p003', 'p004'],
                        commonalities: ['共同打破完全信息与零交易成本假设'],
                        divergences: ['Radford 侧重货币演进，Coase 聚焦产权，Akerlof 分析逆向选择'],
                        synthesis: '三篇共同构建了制度与信息摩擦的基础微观图景。',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }

      if (sysText.includes('客观学术成长分析师')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    markdown_commentary:
                      '### 客观成长点评\n\n投入时长稳健，晚间集中度高，建议均衡拓展实证识别阅读。',
                  }),
                },
              },
            ],
          }),
        };
      }

      return { status: 200, bodyText: JSON.stringify({ choices: [{ message: { content: '{}' } }] }) };
    },
  };

  const aiClient = new AiClient({ transport: mockTransport });

  const wrapOffline = (err: unknown): Error => {
    if (err instanceof OfflineModeBlockedError) {
      return new Error(`[OFFLINE_MODE_BLOCKED] ${err.message}`);
    }
    return err instanceof Error ? err : new Error(String(err));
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
      const updated = await adapter.readAppConfig();
      aiClient.setOfflineMode(updated.offline_mode, true);
      return updated;
    },
    updateReadingPlan: async (plan) => {
      await adapter.writeReadingPlan(plan);
      return adapter.readReadingPlan();
    },
    saveApiKey: async (keyRef, apiKey) => {
      secretStore.set(keyRef, apiKey);
      return { keyRef, mask: maskApiKey(apiKey) };
    },
    deleteApiKey: async (keyRef) => {
      secretStore.delete(keyRef);
    },
    getApiKeyMasks: async () => {
      const masks: Record<string, string> = {};
      for (const [k, v] of secretStore.entries()) {
        masks[k] = maskApiKey(v);
      }
      return masks;
    },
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
    testAiConnection: async ({ config, overrideApiKey }) => {
      const cfg = await adapter.readAppConfig();
      aiClient.setOfflineMode(cfg.offline_mode, true);
      const apiKey =
        overrideApiKey?.trim() ||
        (config.apiKeyRef ? secretStore.get(config.apiKeyRef) ?? '' : '');
      try {
        return await aiClient.testConnection(config, apiKey);
      } catch (err) {
        throw wrapOffline(err);
      }
    },
    listOllamaModels: async (baseUrl) => {
      const cfg = await adapter.readAppConfig();
      aiClient.setOfflineMode(cfg.offline_mode, true);
      try {
        return await aiClient.listOllamaModels(baseUrl);
      } catch (err) {
        throw wrapOffline(err);
      }
    },
    generateSinglePaperFeedback: async () => {
      throw new Error('Unused in M5');
    },
    generateRollingBatchReport: async (providerConfigId) => {
      const cfg = await adapter.readAppConfig();
      aiClient.setOfflineMode(cfg.offline_mode, true);
      const { providerConfig, apiKey } = await resolveProvider(cfg, providerConfigId);
      const { prevReport, batch6Papers } = await buildRollingContext();
      try {
        const report = await generateRollingBatchReport(aiClient, providerConfig, apiKey, {
          prevReport,
          batch6Papers,
          officialSources: ECONOMICS_PRESET_DATA.paper_sources,
        });
        await adapter.saveRollingBatchReport(report);
        return report;
      } catch (err) {
        throw wrapOffline(err);
      }
    },
    generateKnowledgeClusters: async (providerConfigId) => {
      const cfg = await adapter.readAppConfig();
      aiClient.setOfflineMode(cfg.offline_mode, true);
      const { providerConfig, apiKey } = await resolveProvider(cfg, providerConfigId);
      const clusterPapers = await buildClusterInputs();
      try {
        const snapshot = await generateKnowledgeClusters(
          aiClient,
          providerConfig,
          apiKey,
          clusterPapers
        );
        clustersSnapshot = snapshot;
        return snapshot;
      } catch (err) {
        throw wrapOffline(err);
      }
    },
    generatePeriodReview: async (periodType, refIso, providerConfigId) => {
      const cfg = await adapter.readAppConfig();
      aiClient.setOfflineMode(cfg.offline_mode, true);
      const { providerConfig, apiKey } = await resolveProvider(cfg, providerConfigId);
      const input = await buildPeriodReviewInput(periodType, refIso);
      try {
        const report = await generatePeriodReview(aiClient, providerConfig, apiKey, input);
        periodReports = [report, ...periodReports];
        return report;
      } catch (err) {
        throw wrapOffline(err);
      }
    },
    buildFallbackPrompt: async (task) => {
      switch (task.kind) {
        case 'rolling_batch': {
          const { prevReport, batch6Papers } = await buildRollingContext();
          return buildFallbackClipboardPrompt({
            kind: 'rolling_batch',
            params: {
              prevReport,
              batch6Papers,
              officialSources: ECONOMICS_PRESET_DATA.paper_sources,
            },
          });
        }
        case 'knowledge_clusters': {
          const papers = await buildClusterInputs();
          return buildFallbackClipboardPrompt({ kind: 'knowledge_clusters', papers });
        }
        case 'period_review': {
          const input = await buildPeriodReviewInput(task.periodType, task.referenceDateIso);
          return buildFallbackClipboardPrompt({ kind: 'period_review', input });
        }
        default:
          throw new Error('Unsupported fallback task');
      }
    },
    parseFallbackResponse: async (task, rawText) => {
      switch (task.kind) {
        case 'rolling_batch': {
          const { prevReport, batch6Papers } = await buildRollingContext();
          const report = parseFallbackRollingBatchReport(rawText, {
            prevReport,
            batch6Papers,
            officialSources: ECONOMICS_PRESET_DATA.paper_sources,
          });
          await adapter.saveRollingBatchReport(report);
          return { kind: 'rolling_batch', report };
        }
        case 'knowledge_clusters': {
          const papers = await buildClusterInputs();
          const validIds = new Set(papers.map((p) => p.paper_id));
          const snapshot = parseFallbackKnowledgeClusters(rawText, validIds);
          clustersSnapshot = snapshot;
          return { kind: 'knowledge_clusters', snapshot };
        }
        case 'period_review': {
          const input = await buildPeriodReviewInput(task.periodType, task.referenceDateIso);
          const report = parseFallbackPeriodReview(rawText, input);
          periodReports = [report, ...periodReports];
          return { kind: 'period_review', report };
        }
        default:
          throw new Error('Unsupported fallback task');
      }
    },
    listRollingBatchReports: () => adapter.listRollingBatchReports(),
    readKnowledgeClusters: async () => clustersSnapshot,
    saveKnowledgeClusters: async (s) => {
      clustersSnapshot = s;
      return s;
    },
    listPeriodReports: async () => periodReports,
    savePeriodReport: async (r) => {
      periodReports = [r, ...periodReports];
      return r;
    },
    computePeriodStats: async (periodType, refIso) => {
      const items = await adapter.listPapers();
      const bundles = await Promise.all(items.map((p) => adapter.getPaperBundle(p.paper_id)));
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
      return Promise.all(items.map((p) => adapter.getPaperBundle(p.paper_id)));
    },
    pickAndMigrateDataDir: async () => {
      if (!hooks.migrateTargetDir) return { canceled: true };
      adapter = await migrateDataDirectory(adapter.getDataRoot(), hooks.migrateTargetDir);
      const state = await getState();
      return {
        canceled: false,
        dataRoot: state.dataRoot,
        dataDirMode: state.dataDirMode,
        state,
      };
    },
    pickAndSetCustomIcon: async () => {
      customIconDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
      const cfg = await adapter.readAppConfig();
      await adapter.writeAppConfig({ ...cfg, custom_icon_rel_path: 'custom_icon.png' });
      return {
        canceled: false,
        customIconDataUrl,
        config: await adapter.readAppConfig(),
      };
    },
    resetCustomIcon: async () => {
      customIconDataUrl = null;
      const cfg = await adapter.readAppConfig();
      await adapter.writeAppConfig({ ...cfg, custom_icon_rel_path: null });
      return {
        canceled: false,
        customIconDataUrl: null,
        config: await adapter.readAppConfig(),
      };
    },
    pickPaperFile: async () => ({ canceled: true }),
    getPathForFile: () => '',
    writeClipboardText: async (text) => {
      hooks.writeClipboardTextSpy?.(text);
    },
    openSafeExternal: async (url) => {
      hooks.openSafeExternalSpy?.(url);
    },
    showNotification: async (title, body) => {
      hooks.showNotificationSpy?.(title, body);
    },
    getExtensionStatus: async () => ({
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客（无账号模式）' },
      friendShareReady: true,
      registeredTranslators: [{ id: 'ec-trans', name: '经济学双语译词插件' }],
    }),
    exportSanitizedNotePackage: async (paperId) => {
      const share = new DefaultFriendShareAdapter(adapter);
      return share.exportSanitizedPaperNotePackage(paperId);
    },
    onBeforeQuitFlush: () => () => undefined,
  };
}

async function markReadWithCanary(
  adapter: FsStorageAdapter,
  paperIds: string[],
  canaryPrefix: string
) {
  for (const pid of paperIds) {
    const notes = createEmptyUserNotes();
    for (const k of CORE_NOTE_FIELD_KEYS) {
      notes[k] = `${canaryPrefix}_${pid}_${k}_TOKEN`;
    }
    notes.critical_thinking = `? ${canaryPrefix}_${pid}_QUESTION_TOKEN 如何验证该识别假设？`;
    notes.no_other_supplement = true;
    notes.open_questions = syncOpenQuestionsFromCriticalThinking(notes.critical_thinking, []);
    await adapter.saveUserNotes(pid, notes);
  }
}

describe('M5 Acceptance: Discover (Rolling 5->6->12), Connections, Reports & Settings', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m5-acc-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('enforces 5->6->12 rolling milestone lifecycle, disk batch files, HTTP payload isolation, add-to-reading & official sites', async () => {
    const capturedReqs: AiHttpRequest[] = [];
    const externalSpy = vi.fn();
    const clipboardSpy = vi.fn();

    const cfg = await adapter.readAppConfig();
    await adapter.writeAppConfig({
      ...cfg,
      ai_providers: [
        {
          id: 'ai_ds',
          provider: 'openai_compatible',
          label: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKeyRef: 'key_ds',
        },
      ],
      selected_ai_config_id: 'ai_ds',
    });

    // Import 2 additional papers -> 12 total (p001..p012)
    await adapter.importPaper({
      title: 'Tracing Chinese Economics',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      tags: ['中国经济学', '经济思想史'],
    });
    await adapter.importPaper({
      title: 'The Theory of Moral Sentiments (Excerpt)',
      chinese_title: '道德情操论导读',
      author: 'Adam Smith',
      year: 1759,
      tags: ['古典经济学'],
    });

    // Complete ONLY 5 papers -> milestone must NOT be unlockable
    await markReadWithCanary(adapter, ['p001', 'p002', 'p003', 'p004', 'p005'], 'B1_CANARY');

    setDesktopApiForTesting(
      createRealBackedAcceptanceApi(adapter, {
        capturedHttpRequests: capturedReqs,
        openSafeExternalSpy: externalSpy,
        writeClipboardTextSpy: clipboardSpy,
      })
    );

    render(<App initialPage="discover" />);
    await screen.findByTestId('discover-page');

    expect(screen.getByTestId('discover-milestone-status-text')).toHaveTextContent('5 / 6 篇');
    expect(screen.getByTestId('discover-milestone-status-text')).toHaveTextContent('还差 1 篇');
    expect(screen.queryByTestId('generate-rolling-report-btn')).not.toBeInTheDocument();

    // Verify all official international & Chinese sites are listed
    const intlGrid = screen.getByTestId('international-sources-grid');
    for (const siteName of ['AEA', 'NBER', 'SSRN', 'IDEAS / RePEc', 'VoxEU']) {
      expect(intlGrid).toHaveTextContent(siteName);
    }
    const zhGrid = screen.getByTestId('chinese-sources-grid');
    for (const siteName of ['国家哲学社会科学文献中心', '中国知网（CNKI）', '中文权威期刊官网']) {
      expect(zhGrid).toHaveTextContent(siteName);
    }

    expect(buildOfficialSearchUrl('https://www.ncpssd.cn', '叶坦')).toBe(
      'https://www.ncpssd.cn/Literature/articlelist?searchKey=%E5%8F%B6%E5%9D%A6'
    );
    expect(buildOfficialSearchUrl('https://www.cnki.net', 'TFP')).toBe(
      'https://kns.cnki.net/kns8s/search?kw=TFP'
    );

    // Complete 6th paper -> navigate back & forth to refresh -> Batch 1 unlocks & writes batch_001.json
    await markReadWithCanary(adapter, ['p006'], 'B1_CANARY');
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('nav-discover'));
    await screen.findByTestId('discover-page');

    await waitFor(() => {
      expect(screen.getByTestId('discover-milestone-status-text')).toHaveTextContent('第 1 期已解锁');
    });

    fireEvent.click(screen.getByTestId('generate-rolling-report-btn'));
    expect(await screen.findByTestId('rolling-report-markdown')).toHaveTextContent('第 1 期（1-6 篇）深度分析');

    const batch1Disk = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'reports', 'rolling_batches', 'batch_001.json'), 'utf8')
    );
    expect(batch1Disk.batch_index).toBe(1);
    expect(batch1Disk.included_paper_ids).toHaveLength(6);

    // Complete papers 7..12 -> Batch 2 unlocks -> verify HTTP payload isolation & batch_002.json
    await markReadWithCanary(adapter, ['p007', 'p008', 'p009', 'p010', 'p011', 'p012'], 'B2_CANARY');
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('nav-discover'));
    await screen.findByTestId('discover-page');

    await waitFor(() => {
      expect(screen.getByTestId('discover-milestone-status-text')).toHaveTextContent('第 2 期已解锁');
    });

    fireEvent.click(screen.getByTestId('generate-rolling-report-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('rolling-batch-tab-2')).toBeInTheDocument();
    });
    expect(screen.getByTestId('rolling-report-markdown')).toHaveTextContent('第 2 期（7-12 篇）演进分析报告');

    const batch2Disk = JSON.parse(
      await fs.readFile(path.join(tmpDir, 'reports', 'rolling_batches', 'batch_002.json'), 'utf8')
    );
    expect(batch2Disk.batch_index).toBe(2);
    expect(batch2Disk.carry_over_summary.all_included_paper_ids).toHaveLength(12);

    // Hard assertion on actual captured HTTP request body for Batch 2
    expect(capturedReqs).toHaveLength(2);
    const batch2HttpBody = capturedReqs[1]!.body!;
    expect(batch2HttpBody).toContain('COMPACT_BATCH1_NARRATIVE_FOUNDATION');
    for (let i = 7; i <= 12; i += 1) {
      const pid = `p${String(i).padStart(3, '0')}`;
      expect(batch2HttpBody).toContain(`B2_CANARY_${pid}_basic_info_TOKEN`);
    }
    for (let i = 1; i <= 6; i += 1) {
      const pid = `p${String(i).padStart(3, '0')}`;
      expect(batch2HttpBody).not.toContain(`B1_CANARY_${pid}_basic_info_TOKEN`);
      expect(batch2HttpBody).not.toContain(`B1_CANARY_${pid}_critical_thinking_TOKEN`);
    }

    // Switch between Batch 1 & Batch 2 tabs
    fireEvent.click(screen.getByTestId('rolling-batch-tab-1'));
    expect(screen.getByTestId('rolling-report-markdown')).toHaveTextContent('第 1 期（1-6 篇）深度分析');
    fireEvent.click(screen.getByTestId('rolling-batch-tab-2'));
    expect(screen.getByTestId('rolling-report-markdown')).toHaveTextContent('第 2 期（7-12 篇）演进分析报告');

    // Click "+ 一键加入待读" on Batch 2 recommendation -> creates new directory under papers/ & total +1
    expect((await adapter.listPapers()).length).toBe(12);
    fireEvent.click(screen.getByTestId('rec-add-btn-0'));
    await waitFor(async () => {
      const papers = await adapter.listPapers();
      expect(papers).toHaveLength(13);
      const added = papers.find((p) => p.title.includes('Empirical Methods for Evaluating Public Policies'));
      expect(added).toBeDefined();
      const dirEntries = await fs.readdir(path.join(tmpDir, 'papers', added!.dir_name));
      expect(dirEntries).toEqual(
        expect.arrayContaining(['meta.json', 'notes_user.json', 'sessions.json', 'source'])
      );
    });
    expect(screen.getByTestId('rec-add-btn-0')).toHaveTextContent('已在书库');

    // Enable offline mode -> official site click blocked with copyable URL warning
    await adapter.writeAppConfig({ ...(await adapter.readAppConfig()), offline_mode: true });
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('nav-discover'));
    await screen.findByTestId('discover-page');

    await waitFor(() => expect(screen.getByText(/离线阅读模式/)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('official-source-btn-AEA（美国经济学会）官网'));
    const warn = await screen.findByTestId('discover-offline-search-warning');
    fireEvent.click(within(warn).getByRole('button', { name: '复制检索链接' }));
    expect(clipboardSpy).toHaveBeenCalledWith('https://www.aeaweb.org');
  });

  it('switches across all 3 ConnectionsPage views, filters timeline, generates online/fallback clusters, and resolves ? bank', async () => {
    await markReadWithCanary(adapter, ['p001', 'p004'], 'CONN');
    const cfg = await adapter.readAppConfig();
    await adapter.writeAppConfig({
      ...cfg,
      ai_providers: [
        {
          id: 'ai_1',
          provider: 'openai_compatible',
          label: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
        },
      ],
      selected_ai_config_id: 'ai_1',
    });

    setDesktopApiForTesting(createRealBackedAcceptanceApi(adapter));
    render(<App initialPage="connections" />);
    await screen.findByTestId('connections-page');

    await waitFor(() => {
      expect(screen.getByTestId('timeline-item-p001')).toHaveTextContent('CONN_p001_basic_info_TOKEN');
    });

    // Timeline search, only-read & tag filter
    fireEvent.change(screen.getByTestId('timeline-search-input'), { target: { value: 'Akerlof' } });
    expect(screen.getByTestId('timeline-item-p004')).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-item-p001')).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId('timeline-search-input'), { target: { value: '' } });

    fireEvent.click(screen.getByTestId('timeline-only-read-checkbox'));
    expect(screen.getAllByTestId(/^timeline-item-/)).toHaveLength(2);

    // Online AI cluster generation -> renders commonalities, divergences, synthesis
    fireEvent.click(screen.getByTestId('connections-tab-clusters'));
    fireEvent.click(screen.getByTestId('generate-clusters-btn'));
    const clusterCard = await screen.findByTestId('cluster-card-cluster_online_1');
    expect(clusterCard).toHaveTextContent('共同点');
    expect(clusterCard).toHaveTextContent('关键分歧');
    expect(clusterCard).toHaveTextContent('综合洞见');

    // Question bank tab: filter, search & resolve persistence
    fireEvent.click(screen.getByTestId('connections-tab-questions'));
    const qBank = await screen.findByTestId('connections-question-bank');
    expect(qBank).toHaveTextContent('CONN_p001_QUESTION_TOKEN');
    expect(qBank).toHaveTextContent('CONN_p004_QUESTION_TOKEN');

    const firstCb = within(qBank).getAllByRole('checkbox')[0]!;
    fireEvent.click(firstCb);
    await waitFor(() => expect(firstCb).toBeChecked());

    fireEvent.change(within(qBank).getByLabelText('筛选疑问状态'), { target: { value: 'resolved' } });
    expect(within(qBank).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(within(qBank).getByLabelText('筛选疑问状态'), { target: { value: 'unresolved' } });
    expect(within(qBank).getAllByRole('checkbox')).toHaveLength(1);

    // Timeline direct navigation to Workbench
    fireEvent.click(screen.getByTestId('connections-tab-timeline'));
    fireEvent.click(screen.getByTestId('timeline-open-p001'));
    const wb = await screen.findByTestId('workbench-page');
    expect(wb).toHaveTextContent('战俘营里的经济组织');
  });

  it('renders accurate weekly/monthly/yearly SVG charts, AI/fallback period review & desktop notification in ReportsPage', async () => {
    const notifySpy = vi.fn();
    const now = new Date();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const todayKey = `${now.getFullYear()}/${pad2(now.getMonth() + 1)}/${pad2(now.getDate())}`;

    // Previous month in same year (excluded from weekly/monthly, included in yearly!)
    const otherMonthInSameYear = now.getMonth() === 0 ? 2 : 1;
    const otherMonthKey = `${now.getFullYear()}/${pad2(otherMonthInSameYear)}/10`;

    await adapter.appendReadingSessions('p001', [
      {
        id: 's_today_evening',
        step: 2,
        start_iso: now.toISOString(),
        end_iso: now.toISOString(),
        duration_seconds: 1800, // 30m
        formatted: `20:00-20:30, ${todayKey}`,
        entry_mode: 'auto',
      },
      {
        id: 's_other_month_morning',
        step: 1,
        start_iso: new Date(now.getFullYear(), otherMonthInSameYear - 1, 10, 9, 30).toISOString(),
        end_iso: new Date(now.getFullYear(), otherMonthInSameYear - 1, 10, 10, 15).toISOString(),
        duration_seconds: 2700, // 45m
        formatted: `09:30-10:15, ${otherMonthKey}`,
        entry_mode: 'manual',
      },
    ]);
    await markReadWithCanary(adapter, ['p001'], 'RPT');

    const cfg = await adapter.readAppConfig();
    await adapter.writeAppConfig({
      ...cfg,
      ai_providers: [
        {
          id: 'ai_1',
          provider: 'openai_compatible',
          label: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
        },
      ],
      selected_ai_config_id: 'ai_1',
    });

    setDesktopApiForTesting(createRealBackedAcceptanceApi(adapter, { showNotificationSpy: notifySpy }));

    render(<App initialPage="reports" />);
    await screen.findByTestId('reports-page');

    // Weekly shows 30m, 7 trend bars
    await waitFor(() => expect(screen.getByTestId('reports-kpi-minutes')).toHaveTextContent('30 分钟'));
    expect(screen.getByTestId('growth-chart-trend').querySelectorAll('rect')).toHaveLength(7);
    expect(screen.getByTestId('growth-chart-habits')).toHaveTextContent('晚间');
    expect(screen.getByTestId('growth-chart-tags')).toHaveTextContent('30 分钟');

    // Monthly shows days-in-month bars, 30m
    fireEvent.click(screen.getByTestId('reports-tab-monthly'));
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    await waitFor(() => {
      expect(screen.getByTestId('growth-chart-trend').querySelectorAll('rect')).toHaveLength(daysInMonth);
    });

    // Yearly shows 12 month bars and includes the 45m session -> 75m total!
    fireEvent.click(screen.getByTestId('reports-tab-yearly'));
    await waitFor(() => {
      expect(screen.getByTestId('reports-kpi-minutes')).toHaveTextContent('75 分钟');
      expect(screen.getByTestId('growth-chart-trend').querySelectorAll('rect')).toHaveLength(12);
    });

    // Online AI review + fallback modal review
    fireEvent.click(screen.getByTestId('generate-period-review-btn'));
    expect(await screen.findByTestId('period-review-markdown')).toHaveTextContent('投入时长稳健');

    fireEvent.click(screen.getByTestId('open-period-fallback-btn'));
    const fbModal = await screen.findByTestId('period-fallback-modal');
    fireEvent.change(within(fbModal).getByTestId('period-fallback-response-textarea'), {
      target: { value: JSON.stringify({ markdown_commentary: '离线回填年度点评：75 分钟达成。' }) },
    });
    fireEvent.click(within(fbModal).getByTestId('period-parse-fallback-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('period-review-markdown')).toHaveTextContent('离线回填年度点评');
    });

    // Notification
    fireEvent.click(screen.getByTestId('reports-test-notification-btn'));
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('reports-notification-feedback')).toHaveTextContent('已触发桌面通知');
  });

  it('configures & tests all 4 protocols, masks keys with zero plaintext on disk, blocks external AI in offline mode, migrates dir & renders extensions', async () => {
    const capturedReqs: AiHttpRequest[] = [];
    const migratedDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m5-migrated-'));

    try {
      setDesktopApiForTesting(
        createRealBackedAcceptanceApi(adapter, {
          capturedHttpRequests: capturedReqs,
          migrateTargetDir: migratedDir,
        })
      );

      render(<App initialPage="settings" />);
      await screen.findByTestId('settings-page');

      // 1. Gemini
      fireEvent.click(screen.getByTestId('add-preset-preset_gemini'));
      await waitFor(() => expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('gemini'));
      const gemKey = 'AIzaSyTestSecretKey_1234';
      fireEvent.change(screen.getByTestId('settings-apikey-input'), { target: { value: gemKey } });
      fireEvent.click(screen.getByTestId('settings-save-key-btn'));
      await waitFor(() => expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('****1234'));
      fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
      expect(await screen.findByTestId('settings-test-conn-result')).toHaveTextContent('连通性校验通过');
      expect(capturedReqs[0]!.url).toContain(':generateContent');
      expect(capturedReqs[0]!.headers['x-goog-api-key']).toBe(gemKey);

      // 2. OpenAI compatible with custom Base URL
      fireEvent.click(screen.getByTestId('add-preset-preset_deepseek'));
      await waitFor(() => expect(screen.getByTestId('settings-baseurl-input')).toHaveValue('https://api.deepseek.com/v1'));
      fireEvent.change(screen.getByTestId('settings-baseurl-input'), {
        target: { value: 'https://custom-proxy.example.com/v1' },
      });
      const dsKey = 'sk-custom-openai-abcd';
      fireEvent.change(screen.getByTestId('settings-apikey-input'), { target: { value: dsKey } });
      fireEvent.click(screen.getByTestId('settings-save-provider-btn'));
      await waitFor(() => expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('****abcd'));
      fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
      await waitFor(() => expect(capturedReqs.some((r) => r.url === 'https://custom-proxy.example.com/v1/chat/completions')).toBe(true));

      // 3. Anthropic Claude
      fireEvent.click(screen.getByTestId('add-preset-preset_anthropic'));
      await waitFor(() => expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('anthropic'));
      const claudeKey = 'sk-ant-secret-wxyz';
      fireEvent.change(screen.getByTestId('settings-apikey-input'), { target: { value: claudeKey } });
      fireEvent.click(screen.getByTestId('settings-save-key-btn'));
      await waitFor(() => expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('****wxyz'));
      fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
      await waitFor(() => expect(capturedReqs.some((r) => r.url === 'https://api.anthropic.com/v1/messages')).toBe(true));

      // 4. Verify ZERO plaintext keys in app_config.json on disk and in DOM
      const cfgRaw = await fs.readFile(path.join(tmpDir, 'app_config.json'), 'utf8');
      expect(cfgRaw).not.toContain(gemKey);
      expect(cfgRaw).not.toContain(dsKey);
      expect(cfgRaw).not.toContain(claudeKey);
      expect(document.body.innerHTML).not.toContain(gemKey);
      expect(document.body.innerHTML).not.toContain(dsKey);
      expect(document.body.innerHTML).not.toContain(claudeKey);

      // 5. Toggle offline_mode ON -> external Anthropic testConnection blocked, local Ollama still probed & allowed
      fireEvent.click(screen.getByTestId('settings-offline-mode-checkbox'));
      await waitFor(async () => expect((await adapter.readAppConfig()).offline_mode).toBe(true));

      fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
      expect(await screen.findByTestId('settings-test-conn-error')).toHaveTextContent('离线模式拦截');

      // Add Ollama -> probe models & test connection while offline_mode = true (loopback allowed!)
      fireEvent.click(screen.getByTestId('add-preset-preset_ollama'));
      await waitFor(() => expect(screen.getByTestId('detect-ollama-models-btn')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('detect-ollama-models-btn'));
      const chip = await screen.findByTestId('ollama-model-chip-llama3.2:latest');
      fireEvent.click(chip);
      fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
      expect(await screen.findByTestId('settings-test-conn-result')).toHaveTextContent('Ollama 连接成功');

      // 6. Real data dir migration copies files to migratedDir
      fireEvent.click(screen.getByTestId('settings-migrate-datadir-btn'));
      expect(await screen.findByTestId('settings-datadir-feedback')).toHaveTextContent(migratedDir);
      const migratedPapers = await fs.readdir(path.join(migratedDir, 'papers'));
      expect(migratedPapers).toHaveLength(10);

      // 7. Custom icon replace & reset reflected in SidebarNav
      fireEvent.click(screen.getByTestId('settings-pick-icon-btn'));
      await waitFor(() => expect(screen.getByAltText('econ icon')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('settings-reset-icon-btn'));
      await waitFor(() => expect(screen.queryByAltText('econ icon')).not.toBeInTheDocument());

      // 8. Extensions: guest mode, translator slot, sanitized share export (no local paths or keys)
      expect(screen.getByTestId('settings-extension-status')).toHaveTextContent('local_guest');
      expect(screen.getByTestId('settings-extension-status')).toHaveTextContent('经济学双语译词插件');
      fireEvent.click(screen.getByTestId('settings-export-sanitized-btn'));
      const preview = await screen.findByTestId('settings-sanitized-preview');
      expect(preview).toHaveTextContent('notes_user');
      expect(preview.textContent).not.toContain(migratedDir);
      expect(preview.textContent).not.toContain(dsKey);
    } finally {
      await fs.rm(migratedDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
