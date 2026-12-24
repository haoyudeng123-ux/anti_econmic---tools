// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AiClient,
  buildFallbackClipboardPrompt,
  buildRollingPrompt,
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
  type RollingBatchReport,
} from '@anti-economic/core';
import { bootstrapUserData, type FsStorageAdapter } from '@anti-economic/storage-node';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { buildOfficialSearchUrl, renderSafeMarkdown } from '../src/pages/DiscoverPage.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

interface M5TestHooks {
  onRollingPromptBuilt?: (payload: { systemPrompt: string; userPrompt: string }) => void;
  openSafeExternalSpy?: (url: string) => void;
  writeClipboardTextSpy?: (text: string) => void;
  showNotificationSpy?: (title: string, body: string) => void;
  migrateTargetDir?: string;
}

function createRealBackedM5Api(
  adapter: FsStorageAdapter,
  hooks: M5TestHooks = {}
): AntiEconomicDesktopApi {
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
      if (req.url.endsWith('/api/tags')) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            models: [{ name: 'qwen2.5:7b' }, { name: 'deepseek-r1:8b' }],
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
      const userText = String(
        bodyObj?.contents?.[0]?.parts?.[0]?.text ??
          bodyObj?.messages?.[1]?.content ??
          ''
      );

      if (sysText.includes('connectivity probe')) {
        const reply = { choices: [{ message: { content: 'OK' } }] };
        if (req.url.includes('generativelanguage')) {
          return {
            status: 200,
            bodyText: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
          };
        }
        if (req.url.includes('/v1/messages')) {
          return {
            status: 200,
            bodyText: JSON.stringify({ content: [{ type: 'text', text: 'OK' }] }),
          };
        }
        if (req.url.includes('/api/chat')) {
          return { status: 200, bodyText: JSON.stringify({ message: { content: 'OK' } }) };
        }
        return { status: 200, bodyText: JSON.stringify(reply) };
      }

      if (sysText.includes('滚动深度阅读分析')) {
        hooks.onRollingPromptBuilt?.({ systemPrompt: sysText, userPrompt: userText });
        const isBatch2 = sysText.includes('生成《第 2 期');
        const jsonPayload = {
          markdown_report: isBatch2
            ? '## 第 2 期演进对比分析\n\n从第 1 期的基础直觉转向因果识别与制度分析。<script>alert(1)</script>'
            : '## 第 1 期基础直觉总结\n\n已建立价格机制与交易成本直觉。<img src=x onerror=alert(1)>',
          recommendations: [
            {
              title: isBatch2
                ? 'Mostly Harmless Econometrics: Empirical Companion'
                : 'Institutions, Institutional Change and Economic Performance',
              author: isBatch2 ? 'Joshua Angrist & Jörn-Steffen Pischke' : 'Douglass C. North',
              year: isBatch2 ? 2009 : 1990,
              tags: isBatch2 ? ['因果推断', '计量'] : ['制度经济学', '交易成本'],
              reason: isBatch2 ? '承接实证因果识别进阶' : '深化科斯交易成本到制度演进脉络',
              suggested_source_name: 'IDEAS / RePEc',
              search_url: 'https://ideas.repec.org',
            },
          ],
          carry_over_summary: {
            topic_counts: { 市场机制: 4, 因果推断: isBatch2 ? 5 : 1 },
            methodology_profile: isBatch2 ? ['自然观察', 'DID', 'IV'] : ['自然观察', '案例分析'],
            unresolved_questions_focus: ['外部有效性边界'],
            paper_one_line_fingerprints: isBatch2
              ? [
                  { paper_id: 'p007', line: '实证因果识别入门' },
                  { paper_id: 'p008', line: '货币政策与自然失业率' },
                ]
              : [
                  { paper_id: 'p001', line: '战俘营香烟货币与价格形成' },
                  { paper_id: 'p002', line: '价格体系传递分散知识' },
                  { paper_id: 'p003', line: '交易成本与企业边界' },
                  { paper_id: 'p004', line: '柠檬市场与逆向选择' },
                  { paper_id: 'p005', line: '制度激励与租值耗散' },
                  { paper_id: 'p006', line: '信息甄别与教育信号' },
                ],
            evolution_narrative: isBatch2
              ? '第2期已从定性直觉稳步演进至实证识别策略比较。'
              : '第1期建立了市场自发秩序与信息不对称的核心直觉。',
          },
        };
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: JSON.stringify(jsonPayload) } }],
          }),
        };
      }

      if (sysText.includes('聚类专家')) {
        const jsonPayload = {
          clusters: [
            {
              cluster_id: 'cluster_market_info',
              name: '价格体系与信息不对称',
              methodology_or_subfield: '信息经济学 / 机制分析',
              paper_ids: ['p001', 'p002', 'p004'],
              commonalities: ['均关注局部信息分散如何影响资源配置'],
              divergences: ['Hayek 强调价格充分协调，Akerlof 揭示信息不对称导致市场萎缩'],
              synthesis: '将分散知识与逆向选择置于同一坐标系下，能更好理解市场失灵边界。',
            },
          ],
        };
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: JSON.stringify(jsonPayload) } }],
          }),
        };
      }

      if (sysText.includes('客观学术成长分析师')) {
        const jsonPayload = {
          markdown_commentary:
            '### 周期投入客观评估\n\n本周期保持了稳定的夜间精读习惯，建议后续补充实证识别类文献。',
        };
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [{ message: { content: JSON.stringify(jsonPayload) } }],
          }),
        };
      }

      return {
        status: 200,
        bodyText: JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
      };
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
      throw new Error('Not used in M5');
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
          throw new Error('Unsupported fallback kind');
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
          throw new Error('Unsupported fallback kind');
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
      const curr = await adapter.readAppConfig();
      await adapter.writeAppConfig({ ...curr, data_dir_mode: 'custom' });
      const state = await getState();
      return {
        canceled: false,
        dataRoot: hooks.migrateTargetDir,
        dataDirMode: 'custom' as const,
        state: {
          ...state,
          dataRoot: hooks.migrateTargetDir,
          dataDirMode: 'custom' as const,
        },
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
      authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
      friendShareReady: true,
      registeredTranslators: [{ id: 'ec-dict', name: '经济学中英词典' }],
    }),
    exportSanitizedNotePackage: async (paperId) => {
      const shareAdapter = new DefaultFriendShareAdapter(adapter);
      return shareAdapter.exportSanitizedPaperNotePackage(paperId);
    },
    onBeforeQuitFlush: () => () => undefined,
  };
}

async function markPapersAsRead(
  adapter: FsStorageAdapter,
  paperIds: string[],
  labelPrefix: string
) {
  for (let i = 0; i < paperIds.length; i += 1) {
    const pid = paperIds[i]!;
    const notes = createEmptyUserNotes();
    for (const k of CORE_NOTE_FIELD_KEYS) {
      notes[k] = `${labelPrefix}_NOTE_${pid}_${k}`;
    }
    notes.critical_thinking = `? ${labelPrefix}_QUESTION_${pid} 为何该机制成立？`;
    notes.no_other_supplement = true;
    notes.open_questions = syncOpenQuestionsFromCriticalThinking(notes.critical_thinking, []);
    await adapter.saveUserNotes(pid, notes);
  }
}

describe('M5 Pages: Connections, Discover (Rolling 6/12 & Official Sites), Reports (SVG Charts), Settings', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-economic-m5-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: true });
    adapter = boot.adapter;
  });

  afterEach(async () => {
    cleanup();
    setDesktopApiForTesting(null);
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('completes full 6th and 12th paper rolling milestones, verifies Batch 2 incremental isolation, XSS sanitization, official search & add-to-reading', async () => {
    const capturedRollingPrompts: Array<{ systemPrompt: string; userPrompt: string }> = [];
    const externalSpy = vi.fn();
    const clipboardSpy = vi.fn();

    // Configure an active AI provider
    const cfg = await adapter.readAppConfig();
    const aiCfg: AiProviderConfig = {
      id: 'ai_ds',
      provider: 'openai_compatible',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKeyRef: 'key_ds',
    };
    await adapter.writeAppConfig({
      ...cfg,
      ai_providers: [aiCfg],
      selected_ai_config_id: 'ai_ds',
    });

    // Import 2 extra papers so we have 12 papers total (p001..p012)
    await adapter.importPaper({
      title: 'Chinese Economics Roots',
      chinese_title: '中国经济学寻根',
      author: '叶坦',
      year: 1998,
      tags: ['经济史', '制度变迁'],
      reason: '经济思想史考据经典',
    });
    await adapter.importPaper({
      title: 'Minimum Wages and Employment',
      chinese_title: '最低工资与就业（DID）',
      author: 'David Card & Alan Krueger',
      year: 1994,
      tags: ['因果推断', 'DID'],
      reason: '双重差分法经典应用',
    });

    // Complete first 6 papers (p001..p006)
    await markPapersAsRead(adapter, ['p001', 'p002', 'p003', 'p004', 'p005', 'p006'], 'BATCH1_RAW');

    setDesktopApiForTesting(
      createRealBackedM5Api(adapter, {
        onRollingPromptBuilt: (p) => capturedRollingPrompts.push(p),
        openSafeExternalSpy: externalSpy,
        writeClipboardTextSpy: clipboardSpy,
      })
    );

    render(<App initialPage="discover" />);
    await screen.findByTestId('discover-page');

    // Milestone 1 unlocked
    expect(screen.getByTestId('discover-milestone-status-text')).toHaveTextContent('第 1 期已解锁');

    // Official site keyword search construction & openSafeExternal
    const keywordInput = screen.getByTestId('official-search-keyword-input');
    fireEvent.change(keywordInput, { target: { value: 'Akerlof lemons' } });
    fireEvent.click(screen.getByTestId('official-source-btn-NBER（美国国家经济研究局）'));
    expect(externalSpy).toHaveBeenCalledWith(
      'https://www.nber.org/search?q=Akerlof%20lemons'
    );
    expect(buildOfficialSearchUrl('https://ideas.repec.org', 'DID')).toBe(
      'https://ideas.repec.org/cgi-bin/htsearch?q=DID'
    );

    // Generate Batch 1 report
    fireEvent.click(screen.getByTestId('generate-rolling-report-btn'));
    const reportMd1 = await screen.findByTestId('rolling-report-markdown');
    expect(reportMd1).toHaveTextContent('第 1 期基础直觉总结');
    // XSS stripped from rendered report
    expect(reportMd1.innerHTML).not.toContain('<script');
    expect(reportMd1.innerHTML).not.toContain('onerror');

    // Verify sanitization directly for <script>, on*, javascript:
    const sanitized = renderSafeMarkdown(
      '[bad](javascript:alert(1)) <script>window.__xss=1</script><div onclick="alert(2)">ok</div>'
    );
    expect(sanitized).not.toContain('<script');
    expect(sanitized).not.toContain('onclick');
    expect(sanitized).not.toContain('javascript:');

    // One-click add recommendation to reading list -> creates new per-paper folder on disk
    const countBefore = (await adapter.listPapers()).length;
    expect(countBefore).toBe(12);
    fireEvent.click(screen.getByTestId('rec-add-btn-0'));
    await waitFor(async () => {
      const list = await adapter.listPapers();
      expect(list.length).toBe(13);
      expect(
        list.some((p) => p.title.includes('Institutions, Institutional Change'))
      ).toBe(true);
    });
    expect(screen.getByTestId('rec-add-feedback')).toHaveTextContent('已将');

    // Now complete papers 7..12 (p007..p012) to unlock Batch 2!
    await markPapersAsRead(adapter, ['p007', 'p008', 'p009', 'p010', 'p011', 'p012'], 'BATCH2_RAW');

    // Navigate away and back or refresh via auto-trigger toggle to reload state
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
    expect(screen.getByTestId('rolling-report-markdown')).toHaveTextContent('第 2 期演进对比分析');

    // Strictly assert Batch 2 prompt carries ONLY Batch 1 carry_over_summary + papers 7..12, NEVER raw notes from papers 1..6!
    expect(capturedRollingPrompts).toHaveLength(2);
    const batch2Prompt = capturedRollingPrompts[1]!;
    expect(batch2Prompt.userPrompt).toContain('carry_over_summary');
    expect(batch2Prompt.userPrompt).toContain('BATCH2_RAW_NOTE_p007');
    expect(batch2Prompt.userPrompt).not.toContain('BATCH1_RAW_NOTE_p001');
    expect(batch2Prompt.userPrompt).not.toContain('BATCH1_RAW_NOTE_p006');

    // Switch back to Batch 1 tab
    fireEvent.click(screen.getByTestId('rolling-batch-tab-1'));
    expect(screen.getByTestId('rolling-report-markdown')).toHaveTextContent('第 1 期基础直觉总结');

    // Enable offline mode -> official search warns instead of calling external
    await adapter.writeAppConfig({ ...(await adapter.readAppConfig()), offline_mode: true });
    fireEvent.click(screen.getByTestId('nav-overview'));
    await screen.findByTestId('overview-page');
    fireEvent.click(screen.getByTestId('nav-discover'));
    await screen.findByTestId('discover-page');
    await screen.findByText(/离线阅读模式/);

    fireEvent.click(screen.getByTestId('official-source-btn-AEA（美国经济学会）官网'));
    expect(await screen.findByTestId('discover-offline-search-warning')).toHaveTextContent('离线模式');
  });

  it('supports ConnectionsPage timeline filters, AI clusters (online & offline fallback), and full-library question bank', async () => {
    await markPapersAsRead(adapter, ['p001'], 'CONN_TEST');

    const cfg = await adapter.readAppConfig();
    await adapter.writeAppConfig({
      ...cfg,
      offline_mode: true,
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

    setDesktopApiForTesting(createRealBackedM5Api(adapter));

    render(<App initialPage="connections" />);
    await screen.findByTestId('connections-page');

    // Timeline shows 10 preset papers initially, with p001's 1-5 & 6th column excerpts
    await waitFor(() => {
      expect(screen.getByTestId('timeline-item-p001')).toHaveTextContent('CONN_TEST_NOTE_p001');
    });

    // Filter only read -> only p001
    fireEvent.click(screen.getByTestId('timeline-only-read-checkbox'));
    expect(screen.getByTestId('timeline-item-p001')).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-item-p002')).not.toBeInTheDocument();

    // Uncheck onlyRead & filter by tag
    fireEvent.click(screen.getByTestId('timeline-only-read-checkbox'));
    fireEvent.click(screen.getByTestId('timeline-tag-逆向选择'));
    expect(screen.getByTestId('timeline-item-p004')).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-item-p001')).not.toBeInTheDocument();

    // Switch to AI clusters tab -> offline blocks & triggers fallback modal
    fireEvent.click(screen.getByTestId('connections-tab-clusters'));
    fireEvent.click(screen.getByTestId('generate-clusters-btn'));
    expect(await screen.findByTestId('clusters-status-banner')).toHaveTextContent('离线模式');

    fireEvent.click(screen.getByTestId('clusters-fallback-shortcut-btn'));
    const modal = await screen.findByTestId('clusters-fallback-modal');
    const fallbackClustersJson = JSON.stringify({
      clusters: [
        {
          cluster_id: 'cluster_offline_test',
          name: '信息不对称专题簇',
          methodology_or_subfield: '信息经济学',
          paper_ids: ['p001', 'p004'],
          commonalities: ['都聚焦信息结构对市场效率的作用'],
          divergences: ['战俘营偏向货币自发形成，柠檬市场揭示质量逆向选择'],
          synthesis: '从制度自发演进到信息摩擦，构成微观直觉主线。',
        },
      ],
    });
    fireEvent.change(within(modal).getByTestId('clusters-fallback-response-textarea'), {
      target: { value: fallbackClustersJson },
    });
    fireEvent.click(within(modal).getByTestId('clusters-parse-fallback-btn'));

    expect(await screen.findByTestId('cluster-card-cluster_offline_test')).toHaveTextContent(
      '信息不对称专题簇'
    );

    // Switch to ? question bank tab and toggle resolved state -> persists to disk
    fireEvent.click(screen.getByTestId('connections-tab-questions'));
    const qBank = await screen.findByTestId('connections-question-bank');
    expect(qBank).toHaveTextContent('CONN_TEST_QUESTION_p001');
    const checkbox = within(qBank).getByRole('checkbox');
    fireEvent.click(checkbox);
    await waitFor(async () => {
      const b1 = await adapter.getPaperBundle('p001');
      expect(b1.notesUser.open_questions[0]?.resolved).toBe(true);
    });

    // Click paper link in cluster or timeline -> jumps to Workbench
    fireEvent.click(screen.getByTestId('connections-tab-clusters'));
    fireEvent.click(screen.getByTestId('cluster-paper-link-p004'));
    await screen.findByTestId('workbench-page');
  });

  it('renders ReportsPage weekly/monthly/yearly SVG charts, AI objective review, offline fallback, and desktop notifications', async () => {
    const notifySpy = vi.fn();
    const now = new Date();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const dateKey = `${now.getFullYear()}/${pad2(now.getMonth() + 1)}/${pad2(now.getDate())}`;

    // Append real sessions for p001 & mark p001 read
    await adapter.appendReadingSessions(
      'p001',
      [
        {
          id: 's_evening_1',
          step: 2,
          start_iso: now.toISOString(),
          end_iso: now.toISOString(),
          duration_seconds: 2400, // 40m
          formatted: `20:00-20:40, ${dateKey}`,
          entry_mode: 'manual',
        },
      ],
      { 2: 2400 }
    );
    await markPapersAsRead(adapter, ['p001'], 'RPT_TEST');

    const cfg = await adapter.readAppConfig();
    await adapter.writeAppConfig({
      ...cfg,
      offline_mode: false,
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

    setDesktopApiForTesting(
      createRealBackedM5Api(adapter, { showNotificationSpy: notifySpy })
    );

    render(<App initialPage="reports" />);
    await screen.findByTestId('reports-page');

    // KPI reflects 40 minutes & 1 completed paper
    await waitFor(() => {
      expect(screen.getByTestId('reports-kpi-minutes')).toHaveTextContent('40 分钟');
      expect(screen.getByTestId('reports-kpi-completed')).toHaveTextContent('1 篇');
    });

    // All 3 native SVG charts rendered
    expect(screen.getByTestId('growth-chart-trend')).toBeInTheDocument();
    expect(screen.getByTestId('growth-chart-habits')).toHaveTextContent('晚间');
    expect(screen.getByTestId('growth-chart-tags')).toHaveTextContent('40 分钟');

    // Switch to monthly & yearly tabs
    fireEvent.click(screen.getByTestId('reports-tab-monthly'));
    await waitFor(() => {
      expect(screen.getByTestId('growth-chart-trend')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('reports-tab-yearly'));
    await waitFor(() => {
      expect(screen.getByTestId('growth-chart-trend')).toBeInTheDocument();
    });

    // Generate AI objective period review
    fireEvent.click(screen.getByTestId('generate-period-review-btn'));
    expect(await screen.findByTestId('period-review-markdown')).toHaveTextContent(
      '本周期保持了稳定的夜间精读习惯'
    );

    // Trigger desktop notification test
    fireEvent.click(screen.getByTestId('reports-test-notification-btn'));
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('reports-notification-feedback')).toHaveTextContent('已触发桌面通知');
  });

  it('supports SettingsPage 4-protocol AI config, safeStorage key masking, Ollama detection, test connection, toggles, data dir migration, custom icon & extensions', async () => {
    const migratedPath = path.join(tmpDir, 'migrated_custom_root');
    setDesktopApiForTesting(
      createRealBackedM5Api(adapter, { migrateTargetDir: migratedPath })
    );

    render(<App initialPage="settings" />);
    await screen.findByTestId('settings-page');

    // 1. Consumer web membership vs official API explanation is visible
    expect(screen.getByTestId('settings-consumer-vs-api-note')).toHaveTextContent(
      'Gemini Pro / ChatGPT Plus / Claude Pro'
    );

    // 2. Add presets (Gemini, DeepSeek, Anthropic, Ollama)
    fireEvent.click(screen.getByTestId('add-preset-preset_gemini'));
    await waitFor(() => {
      expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('Google Gemini');
    });

    // Save API Key -> UI shows ONLY mask (****9f2a), never plaintext!
    const rawSecret = 'sk-secret-value-9f2a';
    fireEvent.change(screen.getByTestId('settings-apikey-input'), {
      target: { value: rawSecret },
    });
    fireEvent.click(screen.getByTestId('settings-save-key-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('configured-providers-list')).toHaveTextContent('****9f2a');
    });
    expect(document.body.innerHTML).not.toContain(rawSecret);

    // Verify app_config.json on disk contains zero plaintext secret
    const cfgOnDisk = await fs.readFile(path.join(tmpDir, 'app_config.json'), 'utf8');
    expect(cfgOnDisk).not.toContain(rawSecret);

    // Test connection succeeds
    fireEvent.click(screen.getByTestId('settings-test-connection-btn'));
    expect(await screen.findByTestId('settings-test-conn-result')).toHaveTextContent('连通性校验通过');

    // Add Ollama preset & probe local models
    fireEvent.click(screen.getByTestId('add-preset-preset_ollama'));
    await waitFor(() => {
      expect(screen.getByTestId('detect-ollama-models-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('detect-ollama-models-btn'));
    expect(await screen.findByTestId('ollama-model-chip-deepseek-r1:8b')).toBeInTheDocument();

    // Toggle offline_mode & auto_trigger_rolling_report
    fireEvent.click(screen.getByTestId('settings-offline-mode-checkbox'));
    fireEvent.click(screen.getByTestId('settings-auto-rolling-checkbox'));
    await waitFor(async () => {
      const updated = await adapter.readAppConfig();
      expect(updated.offline_mode).toBe(true);
      expect(updated.auto_trigger_rolling_report).toBe(true);
    });

    // Data dir migration
    fireEvent.click(screen.getByTestId('settings-migrate-datadir-btn'));
    expect(await screen.findByTestId('settings-datadir-feedback')).toHaveTextContent(migratedPath);

    // Custom icon replace & reset
    fireEvent.click(screen.getByTestId('settings-pick-icon-btn'));
    expect(await screen.findByTestId('settings-icon-feedback')).toHaveTextContent('自定义图标已生效');
    fireEvent.click(screen.getByTestId('settings-reset-icon-btn'));
    expect(await screen.findByTestId('settings-icon-feedback')).toHaveTextContent('恢复默认白底蓝字 econ');

    // Extension status & sanitized friend-share export preview (no API key, no local paths)
    expect(screen.getByTestId('settings-extension-status')).toHaveTextContent('local_guest');
    expect(screen.getByTestId('settings-extension-status')).toHaveTextContent('经济学中英词典');
    fireEvent.click(screen.getByTestId('settings-export-sanitized-btn'));
    const preview = await screen.findByTestId('settings-sanitized-preview');
    expect(preview).toHaveTextContent('notes_user');
    expect(preview.textContent).not.toContain(rawSecret);
    expect(preview.textContent).not.toContain(tmpDir);
    expect(screen.getByTestId('settings-permission-boundary')).toHaveTextContent('最小权限边界声明');
  });
});
