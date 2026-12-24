import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AiClient,
  AiDocumentVisionPlugin,
  AiEconomicsTranslatorPlugin,
  AiResponseCache,
  computePeriodStats,
  computeTextFingerprint,
  DefaultFriendShareAdapter,
  ECONOMICS_PRESET_DATA,
  exportPaperCitation,
  exportPaperNotesMarkdown,
  generateKnowledgeClusters,
  generatePeriodReview,
  generateRollingBatchReport,
  generateSinglePaperFeedback,
  InMemoryPluginRegistry,
  LocalGuestAuthAdapter,
  mergeGlossaryEntries,
  OfflineModeBlockedError,
  resolveProviderForTask,
  TRANSLATION_CACHE_SCHEMA_VERSION,
  buildFallbackClipboardPrompt,
  parseFallbackKnowledgeClusters,
  parseFallbackPeriodReview,
  parseFallbackRollingBatchReport,
  parseFallbackSinglePaperFeedback,
  selectEligibleRollingBatchPapers,
  type AiProviderConfig,
  type AiRefNotes,
  type AiTaskType,
  type AiTransport,
  type AppConfig,
  type DataDirMode,
  type GlossaryEntry,
  type KnowledgeClusterPaperInput,
  type KnowledgeClustersSnapshot,
  type NoteMarkdownExportOptions,
  type PageVisionParseInput,
  type PaperAnalyticsInput,
  type PaperAnnotationsFile,
  type PaperBundle,
  type PaperFullTranslationCache,
  type PaperMeta,
  type PaperSessionsFile,
  type PaperSourceType,
  type PeriodReport,
  type PeriodReviewInput,
  type RangeTranslationOptionsInput,
  type ReadingPlan,
  type ReadingSessionRecord,
  type ReadingStepNumber,
  type ReportPeriodType,
  type RollingBatchPaperInput,
  type RollingBatchReport,
  type TranslationStyle,
  type UserNotes,
  type WhiteboardDocument,
} from '@anti-economic/core';
import {
  atomicWriteFile,
  atomicWriteJson,
  bootstrapUserData,
  FileWriteQueue,
  FsStorageAdapter,
  migrateDataDirectory,
  resolveDataRoot,
  tryReadJson,
} from '@anti-economic/storage-node';
import { app, clipboard, dialog, ipcMain, Notification, shell, type BrowserWindow } from 'electron';
import type {
  AiAnalysisExecutionOptionsInput,
  AiTestConnectionInput,
  AppBootstrapPayload,
  AppStateSnapshot,
  CustomIconUpdateResult,
  DesktopImportPaperInput,
  DesktopImportSourcePayload,
  DesktopShortcutResult,
  ExtensionStatusSnapshot,
  FallbackParseResult,
  FallbackTaskInput,
  FullTranslationOptionsInput,
  PickAndMigrateDataDirResult,
  PickedPaperFileResult,
  SelectionTranslationOptionsInput,
  SinglePageTranslationInput,
  UpdateCheckResult,
} from '../src/types/ipc.js';
import { SafeSecretsStore } from './safe-secrets.js';

interface DataLocationPointer {
  customDataDir: string | null;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function inferPaperSourceType(filePathOrName: string): Exclude<PaperSourceType, 'none'> {
  const ext = path.extname(filePathOrName).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.md' || ext === '.markdown') return 'md';
  if (ext === '.txt') return 'txt';
  if (ext === '.docx') return 'docx';
  if (ext === '.epub') return 'epub';
  return 'txt';
}

function toUint8Array(raw: unknown): Uint8Array | undefined {
  if (!raw) return undefined;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return undefined;
}

function sanitizePeriodKeyFileName(periodType: ReportPeriodType, periodKey: string): string {
  const safeKey = periodKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${periodType}_${safeKey}.json`;
}

function wrapAiError(err: unknown): Error {
  if (err instanceof OfflineModeBlockedError) {
    return new Error(`[OFFLINE_MODE_BLOCKED] ${err.message}`);
  }
  if (err instanceof Error) return err;
  return new Error(String(err));
}

function compareSemver(latest: string, current: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]!
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length, 3); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function resolveUpdateFeedEndpoint(rawFeed: string): { kind: 'github' | 'json'; url: string } {
  const trimmed = rawFeed.trim();
  if (!trimmed) {
    throw new Error('请先填写更新源地址（例如 GitHub 仓库 owner/repo 或自定义 latest.json 链接）。');
  }
  const ghShort = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (ghShort) {
    return {
      kind: 'github',
      url: `https://api.github.com/repos/${ghShort[1]}/${ghShort[2]}/releases/latest`,
    };
  }
  const ghFull = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(
    trimmed
  );
  if (ghFull) {
    return {
      kind: 'github',
      url: `https://api.github.com/repos/${ghFull[1]}/${ghFull[2]}/releases/latest`,
    };
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('更新源仅支持 HTTP/HTTPS 地址或 GitHub 仓库名（owner/repo）。');
  }
  return { kind: 'json', url: parsed.toString() };
}

export interface IpcRegistrar {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

export interface SecretsStoreLike {
  saveKey(
    dataRoot: string,
    keyRef: string,
    plainApiKey: string
  ): Promise<{ keyRef: string; mask: string }>;
  getKey(dataRoot: string, keyRef: string | undefined): Promise<string>;
  deleteKey(dataRoot: string, keyRef: string): Promise<void>;
  getMasks(dataRoot: string): Promise<Record<string, string>>;
}

export interface IpcRuntimeContext {
  appUserDataDir: string;
  executableDir: string | null;
  getMainWindow: () => BrowserWindow | null;
  aiTransport?: AiTransport;
  secretsStore?: SecretsStoreLike;
}

export class DesktopBackendService {
  private readonly ctx: IpcRuntimeContext;
  private readonly secretsStore: SecretsStoreLike;
  private readonly aiClient: AiClient;
  private readonly reportWriteQueue = new FileWriteQueue();
  private readonly aiCacheQueue = new FileWriteQueue();
  private readonly authAdapter = new LocalGuestAuthAdapter();
  private readonly pluginRegistry = new InMemoryPluginRegistry();
  private readonly translatorPlugin: AiEconomicsTranslatorPlugin;
  private readonly visionPlugin: AiDocumentVisionPlugin;
  private readonly activeTranslationControllers = new Map<string, AbortController>();

  private adapter: FsStorageAdapter | null = null;
  private dataDirMode: DataDirMode = 'default';
  private initPromise: Promise<void> | null = null;
  private aiCacheClearEpoch = 0;

  constructor(ctx: IpcRuntimeContext) {
    this.ctx = ctx;
    this.secretsStore = ctx.secretsStore ?? new SafeSecretsStore();
    this.aiClient = new AiClient(ctx.aiTransport ? { transport: ctx.aiTransport } : {});
    this.translatorPlugin = new AiEconomicsTranslatorPlugin(
      this.aiClient,
      async (providerConfigId?: string) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        return this.resolveActiveProvider(cfg, providerConfigId);
      }
    );
    this.pluginRegistry.registerTranslator(this.translatorPlugin);
    this.visionPlugin = new AiDocumentVisionPlugin(
      this.aiClient,
      async (providerConfigId?: string) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        return this.resolveTaskProvider(cfg, 'page_vision_parse', providerConfigId);
      }
    );
  }

  private getDataLocationPointerPath(): string {
    return path.join(this.ctx.appUserDataDir, 'data_location.json');
  }

  private async readCustomDirPointer(): Promise<string | null> {
    const envOverride = process.env.ANTI_ECONOMIC_DATA_DIR?.trim();
    if (envOverride) {
      return path.resolve(envOverride);
    }
    const res = await tryReadJson<DataLocationPointer>(this.getDataLocationPointerPath());
    if (res.ok && res.exists && res.data?.customDataDir?.trim()) {
      return path.resolve(res.data.customDataDir.trim());
    }
    return null;
  }

  private async writeCustomDirPointer(customDir: string | null): Promise<void> {
    if (process.env.ANTI_ECONOMIC_DATA_DIR?.trim()) return;
    await atomicWriteJson(
      this.getDataLocationPointerPath(),
      { customDataDir: customDir } satisfies DataLocationPointer,
      this.reportWriteQueue
    );
  }

  async ensureInitialized(): Promise<FsStorageAdapter> {
    if (this.adapter) return this.adapter;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const customDir = await this.readCustomDirPointer();
        const resolved = resolveDataRoot({
          customDir,
          executableDir: this.ctx.executableDir,
          appUserDataDir: this.ctx.appUserDataDir,
        });
        this.dataDirMode = process.env.ANTI_ECONOMIC_DATA_DIR?.trim() ? 'custom' : resolved.mode;
        const boot = await bootstrapUserData(resolved.rootDir, {
          seedPresets: true,
          dataDirMode: this.dataDirMode,
        });
        this.adapter = boot.adapter;
        const cfg = await boot.adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
      })().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    await this.initPromise;
    return this.adapter!;
  }

  private async resolveCustomIconDataUrl(
    dataRoot: string,
    config: AppConfig
  ): Promise<string | null> {
    if (!config.custom_icon_rel_path) return null;
    const resolved = path.resolve(dataRoot, config.custom_icon_rel_path);
    const rel = path.relative(dataRoot, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = IMAGE_MIME_BY_EXT[ext];
    if (!mime) return null;
    try {
      const buf = await fs.readFile(resolved);
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      return null;
    }
  }

  async getAppState(): Promise<AppStateSnapshot> {
    const adapter = await this.ensureInitialized();
    const [config, plan, papers, rollingReports] = await Promise.all([
      adapter.readAppConfig(),
      adapter.readReadingPlan(),
      adapter.listPapers(),
      adapter.listRollingBatchReports(),
    ]);
    const customIconDataUrl = await this.resolveCustomIconDataUrl(adapter.getDataRoot(), config);
    return {
      dataRoot: adapter.getDataRoot(),
      dataDirMode: this.dataDirMode,
      config,
      plan,
      papers,
      rollingReports,
      customIconDataUrl,
    };
  }

  async bootstrap(): Promise<AppBootstrapPayload> {
    const state = await this.getAppState();
    return {
      ...state,
      presetsMeta: ECONOMICS_PRESET_DATA.meta,
      readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
      noteTemplate: ECONOMICS_PRESET_DATA.note_template,
      paperSources: ECONOMICS_PRESET_DATA.paper_sources,
      freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
    };
  }

  async updateAppConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
    const adapter = await this.ensureInitialized();
    const current = await adapter.readAppConfig();
    const next: AppConfig = {
      ...current,
      ...patch,
      schema_version: current.schema_version,
      data_dir_mode: this.dataDirMode,
    };
    await adapter.writeAppConfig(next);
    this.aiClient.setOfflineMode(next.offline_mode, true);
    return adapter.readAppConfig();
  }

  async updateReadingPlan(plan: ReadingPlan): Promise<ReadingPlan> {
    const adapter = await this.ensureInitialized();
    await adapter.writeReadingPlan(plan);
    return adapter.readReadingPlan();
  }

  private async resolveActiveProvider(
    config: AppConfig,
    providerConfigId?: string
  ): Promise<{ providerConfig: AiProviderConfig; apiKey: string }> {
    const targetId = providerConfigId ?? config.selected_ai_config_id ?? config.ai_providers[0]?.id;
    const found = config.ai_providers.find((p) => p.id === targetId) ?? config.ai_providers[0];
    if (!found) {
      throw new Error('尚未配置 AI 模型。请先前往「设置」添加模型配置，或使用离线提示词兜底功能。');
    }
    const adapter = await this.ensureInitialized();
    const apiKey = await this.secretsStore.getKey(adapter.getDataRoot(), found.apiKeyRef);
    return { providerConfig: found, apiKey };
  }

  private async resolveTaskProvider(
    config: AppConfig,
    taskType: AiTaskType,
    explicitOverrideId?: string
  ): Promise<{ providerConfig: AiProviderConfig; apiKey: string }> {
    const found = resolveProviderForTask(config, taskType, explicitOverrideId);
    if (!found) {
      throw new Error('尚未配置 AI 模型。请先前往「设置」添加模型配置，或使用离线提示词兜底功能。');
    }
    const adapter = await this.ensureInitialized();
    const apiKey = await this.secretsStore.getKey(adapter.getDataRoot(), found.apiKeyRef);
    return { providerConfig: found, apiKey };
  }

  private async loadAiCache(
    adapter: FsStorageAdapter
  ): Promise<{ cache: AiResponseCache; epoch: number; initialUpdatedAt: string }> {
    const epoch = this.aiCacheClearEpoch;
    const file = await adapter.readAiCache();
    const cache = AiResponseCache.fromFile(file);
    return {
      cache,
      epoch,
      initialUpdatedAt: cache.toFile().updated_at,
    };
  }

  private async persistAiCache(
    adapter: FsStorageAdapter,
    cache: AiResponseCache,
    epoch: number,
    initialUpdatedAt: string
  ): Promise<void> {
    const currentFile = cache.toFile();
    if (currentFile.updated_at === initialUpdatedAt) {
      return;
    }
    if (epoch !== this.aiCacheClearEpoch) {
      return;
    }
    await this.aiCacheQueue.enqueue('ai_cache', async () => {
      if (epoch !== this.aiCacheClearEpoch) {
        return;
      }
      const latestFile = await adapter.readAiCache();
      const merged = AiResponseCache.fromFile(latestFile);
      for (const entry of currentFile.entries) {
        const existing = merged.get(entry.key);
        if (!existing.hit) {
          merged.set(entry.key, entry.value, {
            taskType: entry.taskType,
            modelId: entry.modelId,
          });
        } else {
          const latestTime = existing.entry.lastAccessedAt || '';
          const incomingTime = entry.lastAccessedAt || '';
          if (incomingTime >= latestTime) {
            merged.set(entry.key, entry.value, {
              taskType: entry.taskType,
              modelId: entry.modelId,
            });
          }
        }
      }
      await adapter.saveAiCache(merged.toFile());
    });
  }

  async readKnowledgeClusters(): Promise<KnowledgeClustersSnapshot | null> {
    const adapter = await this.ensureInitialized();
    const filePath = path.join(adapter.getDataRoot(), 'reports', 'knowledge_clusters.json');
    const res = await tryReadJson<KnowledgeClustersSnapshot>(filePath);
    return res.ok && res.exists ? res.data : null;
  }

  async saveKnowledgeClusters(
    snapshot: KnowledgeClustersSnapshot
  ): Promise<KnowledgeClustersSnapshot> {
    const adapter = await this.ensureInitialized();
    const filePath = path.join(adapter.getDataRoot(), 'reports', 'knowledge_clusters.json');
    await atomicWriteJson(filePath, snapshot, this.reportWriteQueue);
    return snapshot;
  }

  async listPeriodReports(): Promise<PeriodReport[]> {
    const adapter = await this.ensureInitialized();
    const dirPath = path.join(adapter.getDataRoot(), 'reports', 'period_reports');
    try {
      const files = await fs.readdir(dirPath);
      const reports: PeriodReport[] = [];
      for (const f of files) {
        if (!f.endsWith('.json')) continue;
        const res = await tryReadJson<PeriodReport>(path.join(dirPath, f));
        if (res.ok && res.exists && res.data) {
          reports.push(res.data);
        }
      }
      return reports.sort((a, b) => b.generated_at.localeCompare(a.generated_at));
    } catch {
      return [];
    }
  }

  async savePeriodReport(report: PeriodReport): Promise<PeriodReport> {
    const adapter = await this.ensureInitialized();
    const dirPath = path.join(adapter.getDataRoot(), 'reports', 'period_reports');
    const fileName = sanitizePeriodKeyFileName(report.period_type, report.period_key);
    await atomicWriteJson(path.join(dirPath, fileName), report, this.reportWriteQueue);
    return report;
  }

  async listAllPaperBundles(): Promise<PaperBundle[]> {
    const adapter = await this.ensureInitialized();
    const papers = await adapter.listPapers();
    return Promise.all(papers.map((p) => adapter.getPaperBundle(p.paper_id)));
  }

  private async buildPaperAnalyticsInputs(): Promise<PaperAnalyticsInput[]> {
    const adapter = await this.ensureInitialized();
    const items = await adapter.listPapers();
    const sessionFiles = await Promise.all(
      items.map((p) => adapter.readPaperSessions(p.paper_id))
    );
    return items.map((item, idx) => ({
      paper_id: item.paper_id,
      title: item.title,
      chinese_title: item.chinese_title,
      tags: item.tags,
      is_read: item.is_read,
      first_completed_at: item.first_completed_at,
      total_minutes: item.total_minutes,
      sessions: sessionFiles[idx]?.sessions ?? [],
    }));
  }

  private async buildRollingBatchContext(): Promise<{
    prevReport: RollingBatchReport | null;
    batch6Papers: RollingBatchPaperInput[];
  }> {
    const adapter = await this.ensureInitialized();
    const [papers, rollingReports] = await Promise.all([
      adapter.listPapers(),
      adapter.listRollingBatchReports(),
    ]);
    const selection = selectEligibleRollingBatchPapers(papers, rollingReports);
    if (!selection.readyBatch6) {
      throw new Error(
        `当前未归档的已读论文共 ${selection.pendingOrdered.length} 篇，还差 ${6 - selection.pendingOrdered.length} 篇即可生成第 ${selection.nextBatchIndex} 期滚动报告。`
      );
    }

    const bundles = await Promise.all(
      selection.readyBatch6.map((item) => adapter.getPaperBundle(item.paper_id))
    );
    const batch6Papers: RollingBatchPaperInput[] = selection.readyBatch6.map((item, idx) => {
      const b = bundles[idx]!;
      const aiSummaryParts = b.notesAiRef
        ? Object.values(b.notesAiRef.columns).filter((v) => v.trim().length > 0)
        : [];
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
        ...(aiSummaryParts.length > 0
          ? { ai_ref_summary: aiSummaryParts.join(' | ').slice(0, 400) }
          : {}),
        total_minutes: item.total_minutes,
      };
    });

    return {
      prevReport: selection.prevReport,
      batch6Papers,
    };
  }

  private async buildKnowledgeClusterInputs(): Promise<KnowledgeClusterPaperInput[]> {
    const adapter = await this.ensureInitialized();
    const items = await adapter.listPapers();
    const bundles = await Promise.all(items.map((p) => adapter.getPaperBundle(p.paper_id)));

    const withContent = bundles.filter((b, idx) => {
      const item = items[idx]!;
      return item.is_read || item.completed_count > 0;
    });
    // Cap empty-notes fallback to 3 compact papers to avoid packing the entire preset library & burning tokens
    const targetBundles = withContent.length > 0 ? withContent : bundles.slice(0, 3);

    return targetBundles.map((b) => ({
      paper_id: b.meta.paper_id,
      title: b.meta.title,
      chinese_title: b.meta.chinese_title,
      author: b.meta.author,
      year: b.meta.year,
      tags: b.meta.tags,
      notes_user: {
        basic_info: b.notesUser.basic_info || b.meta.reason.slice(0, 120),
        research_question: b.notesUser.research_question,
        marginal_contribution: b.notesUser.marginal_contribution,
        mechanism_or_identification: b.notesUser.mechanism_or_identification,
        key_findings: b.notesUser.key_findings,
        critical_thinking: b.notesUser.critical_thinking,
        other_text: b.notesUser.other_text,
      },
      ...(b.notesAiRef
        ? { ai_ref_summary: b.notesAiRef.columns.basic_info.slice(0, 200) }
        : {}),
    }));
  }

  private async buildPeriodReviewInput(
    periodType: ReportPeriodType,
    referenceDateIso?: string
  ): Promise<PeriodReviewInput> {
    const adapter = await this.ensureInitialized();
    const [analyticsInputs, plan, items] = await Promise.all([
      this.buildPaperAnalyticsInputs(),
      adapter.readReadingPlan(),
      adapter.listPapers(),
    ]);
    const refDate = referenceDateIso ? new Date(referenceDateIso) : new Date();
    const stats = computePeriodStats(analyticsInputs, periodType, refDate);
    const titleById = new Map(items.map((i) => [i.paper_id, i.chinese_title || i.title]));
    const unresolvedCount = items.reduce((sum, i) => sum + i.unresolved_questions_count, 0);

    return {
      period_type: stats.periodType,
      period_key: stats.periodKey,
      total_minutes: stats.totalMinutes,
      completed_papers: stats.completedPapersCount,
      average_minutes_per_paper: stats.averageMinutesPerCompletedPaper,
      preferred_time_slot: stats.preferredTimeSlot?.label,
      top_tags: stats.tagDistribution.slice(0, 6).map((t) => ({
        tag: t.tag,
        minutes: t.minutes,
        paperCount: t.paperCount,
      })),
      completed_paper_titles: stats.completedPaperIds
        .map((id) => titleById.get(id) ?? id)
        .filter(Boolean),
      unresolved_questions_count: unresolvedCount,
      weekly_target_minutes: plan.weeklyTargetMinutes,
    };
  }

  async registerHandlers(registrar: IpcRegistrar = ipcMain): Promise<void> {
    registrar.handle('app:bootstrap', () => this.bootstrap());
    registrar.handle('app:getState', () => this.getAppState());
    registrar.handle('config:update', (_e, patch: Partial<AppConfig>) => this.updateAppConfig(patch));
    registrar.handle('plan:update', (_e, plan: ReadingPlan) => this.updateReadingPlan(plan));

    // Secrets
    registrar.handle('secrets:saveKey', async (_e, keyRef: string, apiKey: string) => {
      const adapter = await this.ensureInitialized();
      return this.secretsStore.saveKey(adapter.getDataRoot(), keyRef, apiKey);
    });
    registrar.handle('secrets:deleteKey', async (_e, keyRef: string) => {
      const adapter = await this.ensureInitialized();
      await this.secretsStore.deleteKey(adapter.getDataRoot(), keyRef);
    });
    registrar.handle('secrets:getMasks', async () => {
      const adapter = await this.ensureInitialized();
      return this.secretsStore.getMasks(adapter.getDataRoot());
    });

    // Library & Paper CRUD
    registrar.handle('library:list', async () => {
      const adapter = await this.ensureInitialized();
      return adapter.listPapers();
    });
    registrar.handle('library:rebuildIndex', async () => {
      const adapter = await this.ensureInitialized();
      const idx = await adapter.rebuildLibraryIndex();
      return idx.papers;
    });
    registrar.handle('paper:getBundle', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.getPaperBundle(paperId);
    });
    registrar.handle('paper:markOpened', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.markPaperOpened(paperId);
    });
    registrar.handle('paper:import', async (_e, input: DesktopImportPaperInput) => {
      const adapter = await this.ensureInitialized();
      const sourceFile = input.sourceFile
        ? {
            fileName: input.sourceFile.fileName,
            sourceType: input.sourceFile.sourceType,
            sourcePath: input.sourceFile.sourcePath,
            bytes: toUint8Array(input.sourceFile.bytes),
          }
        : undefined;
      return adapter.importPaper({
        ...input,
        sourceFile,
      });
    });
    registrar.handle(
      'paper:attachSource',
      async (_e, paperId: string, source: DesktopImportSourcePayload) => {
        const adapter = await this.ensureInitialized();
        return adapter.attachSourceToPaper(paperId, {
          fileName: source.fileName,
          sourceType: source.sourceType,
          sourcePath: source.sourcePath,
          bytes: toUint8Array(source.bytes),
        });
      }
    );
    registrar.handle('paper:readSourceBytes', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.readPaperSourceBytes(paperId);
    });
    registrar.handle('paper:saveMeta', async (_e, paperId: string, meta: PaperMeta) => {
      const adapter = await this.ensureInitialized();
      return adapter.savePaperMeta(paperId, meta);
    });
    registrar.handle('paper:saveNotes', async (_e, paperId: string, notes: UserNotes) => {
      const adapter = await this.ensureInitialized();
      return adapter.saveUserNotes(paperId, notes);
    });
    registrar.handle('paper:saveAiRef', async (_e, paperId: string, aiRef: AiRefNotes) => {
      const adapter = await this.ensureInitialized();
      return adapter.saveAiRefNotes(paperId, aiRef);
    });
    registrar.handle(
      'paper:appendSessions',
      async (
        _e,
        paperId: string,
        newSessions: ReadingSessionRecord[],
        stepIncrements?: Partial<Record<ReadingStepNumber, number>>
      ) => {
        const adapter = await this.ensureInitialized();
        return adapter.appendReadingSessions(paperId, newSessions, stepIncrements);
      }
    );
    registrar.handle(
      'paper:saveSessions',
      async (_e, paperId: string, sessionsFile: PaperSessionsFile) => {
        const adapter = await this.ensureInitialized();
        return adapter.saveSessionsFile(paperId, sessionsFile);
      }
    );
    registrar.handle('paper:ensureStructuredText', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.ensureStructuredText(paperId);
    });
    registrar.handle('paper:getAnnotations', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.readPaperAnnotations(paperId);
    });
    registrar.handle(
      'paper:saveAnnotations',
      async (_e, paperId: string, annotations: PaperAnnotationsFile) => {
        const adapter = await this.ensureInitialized();
        return adapter.savePaperAnnotations(paperId, annotations);
      }
    );

    // AI Engine
    registrar.handle('ai:testConnection', async (_e, input: AiTestConnectionInput) => {
      const adapter = await this.ensureInitialized();
      const cfg = await adapter.readAppConfig();
      this.aiClient.setOfflineMode(cfg.offline_mode, true);
      const apiKey =
        input.overrideApiKey?.trim() ||
        (await this.secretsStore.getKey(adapter.getDataRoot(), input.config.apiKeyRef));
      const isLocalLoopback =
        /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(
          (input.config.baseUrl || '').trim()
        );
      if (input.config.provider !== 'ollama' && !isLocalLoopback && !apiKey.trim()) {
        throw new Error(
          '当前配置尚未绑定有效的 API Key：请先粘贴 API Key 并点击「加密保存密钥」或「保存模型配置」（确认看到“当前掩码：****后四位”）后再测试连接。'
        );
      }
      try {
        return await this.aiClient.testConnection(input.config, apiKey);
      } catch (err) {
        const wrapped = wrapAiError(err);
        if (/HTTP\s*401|Authentication Fails|invalid_api_key/i.test(wrapped.message)) {
          throw new Error(
            `${wrapped.message} —— 请检查：① API Key 是否复制完整无多余空格；② Key 是否属于当前选择的平台（例如 DeepSeek 需在 platform.deepseek.com 申请）且账户余额充足；③ 可点击「拉取当前 Key 可用模型」核对可用模型列表。`
          );
        }
        throw wrapped;
      }
    });

    registrar.handle('ai:listOllamaModels', async (_e, baseUrl?: string) => {
      const adapter = await this.ensureInitialized();
      const cfg = await adapter.readAppConfig();
      this.aiClient.setOfflineMode(cfg.offline_mode, true);
      try {
        return await this.aiClient.listOllamaModels(baseUrl);
      } catch (err) {
        throw wrapAiError(err);
      }
    });

    registrar.handle('ai:listProviderModels', async (_e, input: AiTestConnectionInput) => {
      const adapter = await this.ensureInitialized();
      const cfg = await adapter.readAppConfig();
      this.aiClient.setOfflineMode(cfg.offline_mode, true);
      const apiKey =
        input.overrideApiKey?.trim() ||
        (await this.secretsStore.getKey(adapter.getDataRoot(), input.config.apiKeyRef));
      try {
        return await this.aiClient.listAvailableModels(input.config, apiKey);
      } catch (err) {
        throw wrapAiError(err);
      }
    });

    registrar.handle(
      'ai:generateSingleFeedback',
      async (
        _e,
        paperId: string,
        providerConfigId?: string,
        options?: AiAnalysisExecutionOptionsInput
      ) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig, apiKey } = await this.resolveTaskProvider(
          cfg,
          'single_paper_feedback',
          providerConfigId
        );
        const [bundle, glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          adapter.getPaperBundle(paperId),
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);
        const fullText = bundle.extractedText?.fullText || bundle.meta.reason || '';

        try {
          const aiRef = await generateSinglePaperFeedback(
            this.aiClient,
            providerConfig,
            apiKey,
            {
              paper: bundle.meta,
              fullText,
              glossary,
            },
            {
              cache,
              glossary,
              skipCache: options?.skipCache,
              forceRefresh: options?.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          return await adapter.saveAiRefNotes(paperId, aiRef);
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle(
      'ai:generateRollingBatch',
      async (_e, providerConfigId?: string, options?: AiAnalysisExecutionOptionsInput) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig, apiKey } = await this.resolveTaskProvider(
          cfg,
          'rolling_batch',
          providerConfigId
        );
        const [{ prevReport, batch6Papers }, glossary, { cache, epoch, initialUpdatedAt }] =
          await Promise.all([
            this.buildRollingBatchContext(),
            adapter.readGlossary(),
            this.loadAiCache(adapter),
          ]);

        try {
          const report = await generateRollingBatchReport(
            this.aiClient,
            providerConfig,
            apiKey,
            {
              prevReport,
              batch6Papers,
              officialSources: ECONOMICS_PRESET_DATA.paper_sources,
            },
            {
              cache,
              glossary,
              skipCache: options?.skipCache,
              forceRefresh: options?.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          await adapter.saveRollingBatchReport(report);
          return report;
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle(
      'ai:generateKnowledgeClusters',
      async (_e, providerConfigId?: string, options?: AiAnalysisExecutionOptionsInput) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig, apiKey } = await this.resolveTaskProvider(
          cfg,
          'knowledge_clusters',
          providerConfigId
        );
        const [papers, glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          this.buildKnowledgeClusterInputs(),
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);

        try {
          const snapshot = await generateKnowledgeClusters(
            this.aiClient,
            providerConfig,
            apiKey,
            papers,
            {
              cache,
              glossary,
              skipCache: options?.skipCache,
              forceRefresh: options?.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          return await this.saveKnowledgeClusters(snapshot);
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle(
      'ai:generatePeriodReview',
      async (
        _e,
        periodType: ReportPeriodType,
        referenceDateIso?: string,
        providerConfigId?: string,
        options?: AiAnalysisExecutionOptionsInput
      ) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig, apiKey } = await this.resolveTaskProvider(
          cfg,
          'period_review',
          providerConfigId
        );
        const [input, glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          this.buildPeriodReviewInput(periodType, referenceDateIso),
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);

        try {
          const report = await generatePeriodReview(
            this.aiClient,
            providerConfig,
            apiKey,
            input,
            {
              cache,
              glossary,
              skipCache: options?.skipCache,
              forceRefresh: options?.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          return await this.savePeriodReport(report);
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle('ai:getGlossary', async () => {
      const adapter = await this.ensureInitialized();
      return adapter.readGlossary();
    });

    registrar.handle('ai:saveGlossary', async (_e, entries: GlossaryEntry[]) => {
      const adapter = await this.ensureInitialized();
      return adapter.saveGlossary(entries);
    });

    registrar.handle('ai:clearCache', async () => {
      const adapter = await this.ensureInitialized();
      this.aiCacheClearEpoch += 1;
      await this.aiCacheQueue.enqueue('ai_cache', async () => {
        await adapter.clearAiCache();
      });
    });

    registrar.handle('ai:getUsageSummary', async () => {
      return this.aiClient.getUsageSummary();
    });

    registrar.handle('ai:buildFallbackPrompt', async (_e, task: FallbackTaskInput) => {
      const adapter = await this.ensureInitialized();
      switch (task.kind) {
        case 'single_paper_feedback': {
          const bundle = await adapter.getPaperBundle(task.paperId);
          return buildFallbackClipboardPrompt({
            kind: 'single_paper_feedback',
            input: {
              paper: bundle.meta,
              fullText: bundle.extractedText?.fullText || bundle.meta.reason || '',
            },
          });
        }
        case 'rolling_batch': {
          const { prevReport, batch6Papers } = await this.buildRollingBatchContext();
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
          const papers = await this.buildKnowledgeClusterInputs();
          return buildFallbackClipboardPrompt({
            kind: 'knowledge_clusters',
            papers,
          });
        }
        case 'period_review': {
          const input = await this.buildPeriodReviewInput(task.periodType, task.referenceDateIso);
          return buildFallbackClipboardPrompt({
            kind: 'period_review',
            input,
          });
        }
      }
    });

    registrar.handle(
      'ai:parseFallbackResponse',
      async (_e, task: FallbackTaskInput, rawText: string): Promise<FallbackParseResult> => {
        const adapter = await this.ensureInitialized();
        switch (task.kind) {
          case 'single_paper_feedback': {
            const parsed = parseFallbackSinglePaperFeedback(rawText, task.paperId);
            const saved = await adapter.saveAiRefNotes(task.paperId, parsed);
            return { kind: 'single_paper_feedback', aiRef: saved };
          }
          case 'rolling_batch': {
            const { prevReport, batch6Papers } = await this.buildRollingBatchContext();
            const parsed = parseFallbackRollingBatchReport(rawText, {
              prevReport,
              batch6Papers,
              officialSources: ECONOMICS_PRESET_DATA.paper_sources,
            });
            await adapter.saveRollingBatchReport(parsed);
            return { kind: 'rolling_batch', report: parsed };
          }
          case 'knowledge_clusters': {
            const papers = await this.buildKnowledgeClusterInputs();
            const validIds = new Set(papers.map((p) => p.paper_id));
            const parsed = parseFallbackKnowledgeClusters(rawText, validIds);
            const saved = await this.saveKnowledgeClusters(parsed);
            return { kind: 'knowledge_clusters', snapshot: saved };
          }
          case 'period_review': {
            const input = await this.buildPeriodReviewInput(task.periodType, task.referenceDateIso);
            const parsed = parseFallbackPeriodReview(rawText, input);
            const saved = await this.savePeriodReport(parsed);
            return { kind: 'period_review', report: saved };
          }
        }
      }
    );

    // Reports & Analytics Persistence
    registrar.handle('reports:listRolling', async () => {
      const adapter = await this.ensureInitialized();
      return adapter.listRollingBatchReports();
    });
    registrar.handle('reports:readKnowledgeClusters', () => this.readKnowledgeClusters());
    registrar.handle('reports:saveKnowledgeClusters', (_e, snapshot: KnowledgeClustersSnapshot) =>
      this.saveKnowledgeClusters(snapshot)
    );
    registrar.handle('reports:listPeriodReports', () => this.listPeriodReports());
    registrar.handle('reports:savePeriodReport', (_e, report: PeriodReport) =>
      this.savePeriodReport(report)
    );
    registrar.handle(
      'analytics:computePeriodStats',
      async (_e, periodType: ReportPeriodType, referenceDateIso?: string) => {
        const inputs = await this.buildPaperAnalyticsInputs();
        const refDate = referenceDateIso ? new Date(referenceDateIso) : new Date();
        return computePeriodStats(inputs, periodType, refDate);
      }
    );
    registrar.handle('analytics:listAllPaperBundles', () => this.listAllPaperBundles());

    // Data Dir Migration & Custom Icon
    registrar.handle('dataDir:pickAndMigrate', async (): Promise<PickAndMigrateDataDirResult> => {
      const adapter = await this.ensureInitialized();
      const win = this.ctx.getMainWindow();
      const dialogOpts: Electron.OpenDialogOptions = {
        title: '选择新的本地数据目录',
        properties: ['openDirectory', 'createDirectory'],
      };
      const picked = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);

      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true };
      }

      const targetDir = path.resolve(picked.filePaths[0]!);
      const currentDir = path.resolve(adapter.getDataRoot());
      const rel = path.relative(currentDir, targetDir);
      if (targetDir === currentDir || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        throw new Error('目标目录不能与当前数据目录相同或位于当前数据目录内部。');
      }

      const nextAdapter = await migrateDataDirectory(currentDir, targetDir);
      this.adapter = nextAdapter;
      this.dataDirMode = 'custom';
      await this.writeCustomDirPointer(targetDir);

      const state = await this.getAppState();
      return {
        canceled: false,
        dataRoot: state.dataRoot,
        dataDirMode: state.dataDirMode,
        state,
      };
    });

    registrar.handle('icon:pickAndSet', async (): Promise<CustomIconUpdateResult> => {
      const adapter = await this.ensureInitialized();
      const win = this.ctx.getMainWindow();
      const dialogOpts: Electron.OpenDialogOptions = {
        title: '选择自定义应用图标（PNG / SVG / JPG / WEBP）',
        properties: ['openFile'],
        filters: [{ name: '图标图片', extensions: ['png', 'svg', 'jpg', 'jpeg', 'webp', 'ico'] }],
      };
      const picked = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);

      if (picked.canceled || picked.filePaths.length === 0) {
        const cfg = await adapter.readAppConfig();
        const customIconDataUrl = await this.resolveCustomIconDataUrl(adapter.getDataRoot(), cfg);
        return { canceled: true, customIconDataUrl, config: cfg };
      }

      const srcFile = picked.filePaths[0]!;
      const ext = path.extname(srcFile).toLowerCase();
      if (!(ext in IMAGE_MIME_BY_EXT)) {
        throw new Error('不支持的图片格式，请选择 PNG、SVG、JPG、WEBP 或 ICO 文件。');
      }

      const destRel = `custom_icon${ext}`;
      const destPath = path.join(adapter.getDataRoot(), destRel);
      const buf = await fs.readFile(srcFile);
      if (buf.byteLength > 4 * 1024 * 1024) {
        throw new Error('图标文件过大（超过 4MB），请选择更轻量的图片。');
      }
      const prevCfg = await adapter.readAppConfig();
      await atomicWriteFile(destPath, new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      if (prevCfg.custom_icon_rel_path && prevCfg.custom_icon_rel_path !== destRel) {
        const oldPath = path.resolve(adapter.getDataRoot(), prevCfg.custom_icon_rel_path);
        const rel = path.relative(adapter.getDataRoot(), oldPath);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          await fs.unlink(oldPath).catch(() => undefined);
        }
      }

      const nextCfg = await this.updateAppConfig({ custom_icon_rel_path: destRel });
      const customIconDataUrl = await this.resolveCustomIconDataUrl(adapter.getDataRoot(), nextCfg);
      return {
        canceled: false,
        customIconDataUrl,
        config: nextCfg,
      };
    });

    registrar.handle('icon:reset', async (): Promise<CustomIconUpdateResult> => {
      const adapter = await this.ensureInitialized();
      const prevCfg = await adapter.readAppConfig();
      if (prevCfg.custom_icon_rel_path) {
        const oldPath = path.resolve(adapter.getDataRoot(), prevCfg.custom_icon_rel_path);
        const rel = path.relative(adapter.getDataRoot(), oldPath);
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
          await fs.unlink(oldPath).catch(() => undefined);
        }
      }
      const nextCfg = await this.updateAppConfig({ custom_icon_rel_path: null });
      return {
        canceled: false,
        customIconDataUrl: null,
        config: nextCfg,
      };
    });

    // System Utilities
    registrar.handle('dialog:pickPaperFile', async (): Promise<PickedPaperFileResult> => {
      const win = this.ctx.getMainWindow();
      const dialogOpts: Electron.OpenDialogOptions = {
        title: '选择要导入的经济学论文（PDF / Markdown / TXT / DOCX / EPUB）',
        properties: ['openFile'],
        filters: [
          { name: '学术文献', extensions: ['pdf', 'md', 'markdown', 'txt', 'docx', 'epub'] },
        ],
      };
      const picked = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);

      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true };
      }

      const filePath = picked.filePaths[0]!;
      return {
        canceled: false,
        filePath,
        fileName: path.basename(filePath),
        sourceType: inferPaperSourceType(filePath),
      };
    });

    registrar.handle('clipboard:writeText', (_e, text: string) => {
      clipboard.writeText(String(text ?? ''));
    });

    registrar.handle('shell:openSafeExternal', async (_e, rawUrl: string) => {
      let parsed: URL;
      try {
        parsed = new URL(String(rawUrl ?? '').trim());
      } catch {
        throw new Error('无效的外部链接 URL');
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(`出于安全策略限制，拒绝打开非 HTTP/HTTPS 协议链接：${parsed.protocol}`);
      }
      await shell.openExternal(parsed.toString());
    });

    registrar.handle('notify:show', (_e, title: string, body: string) => {
      if (Notification.isSupported()) {
        new Notification({
          title: String(title ?? 'Anti-economic'),
          body: String(body ?? ''),
        }).show();
      }
    });

    registrar.handle('system:createDesktopShortcut', async (): Promise<DesktopShortcutResult> => {
      if (process.platform !== 'win32') {
        return {
          ok: false,
          message: '一键创建桌面快捷方式目前支持 Windows 系统，macOS 可直接将应用拖入“应用程序”或桌面替身。',
        };
      }
      const desktopDir = app.getPath('desktop');
      const shortcutPath = path.join(desktopDir, 'Anti-economic.lnk');
      const targetExe = process.execPath;
      const ok = shell.writeShortcutLink(shortcutPath, 'create', {
        target: targetExe,
        cwd: path.dirname(targetExe),
        description: 'Anti-economic 现代学术精读工作台',
        icon: targetExe,
        iconIndex: 0,
      });
      if (!ok) {
        return {
          ok: false,
          message: '创建桌面快捷方式失败，请检查桌面目录写入权限。',
        };
      }
      return {
        ok: true,
        shortcutPath,
        message: `已在桌面创建快捷方式：${shortcutPath}`,
      };
    });

    registrar.handle('app:getVersion', async (): Promise<string> => {
      return app.getVersion() || '0.1.0';
    });

    registrar.handle(
      'app:checkForUpdates',
      async (_e, rawFeedUrl?: string): Promise<UpdateCheckResult> => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        const currentVersion = app.getVersion() || '0.1.0';
        if (cfg.offline_mode) {
          throw new Error('[OFFLINE_MODE_BLOCKED] 当前处于纯离线模式，已暂停在线检查更新。');
        }
        const feedInput = (rawFeedUrl ?? cfg.update_feed_url ?? '').trim();
        const endpoint = resolveUpdateFeedEndpoint(feedInput);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        let res: Response;
        try {
          res = await globalThis.fetch(endpoint.url, {
            headers: {
              Accept: 'application/json',
              'User-Agent': `Anti-economic/${currentVersion}`,
            },
            signal: controller.signal,
          });
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            throw new Error('检查更新超时（15 秒），请稍后重试或检查网络连接。');
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
        if (!res.ok) {
          throw new Error(`检查更新失败（HTTP ${res.status}），请确认更新源地址可公开访问。`);
        }
        const data = (await res.json()) as Record<string, unknown>;
        let latestVersion = currentVersion;
        let releaseNotes = '';
        let downloadUrl = '';
        let publishedAt = '';

        if (endpoint.kind === 'github') {
          latestVersion = String(data.tag_name ?? data.name ?? currentVersion).replace(/^v/i, '');
          releaseNotes = String(data.body ?? '').trim();
          publishedAt = String(data.published_at ?? '');
          const assets = Array.isArray(data.assets) ? (data.assets as Array<Record<string, unknown>>) : [];
          const winAsset = assets.find((a) =>
            /setup.*\.exe$|\.zip$/i.test(String(a.name ?? ''))
          );
          downloadUrl = String(
            winAsset?.browser_download_url ?? data.html_url ?? ''
          ).trim();
        } else {
          latestVersion = String(data.version ?? currentVersion).replace(/^v/i, '');
          releaseNotes = String(data.notes ?? data.releaseNotes ?? '').trim();
          downloadUrl = String(data.downloadUrl ?? data.url ?? '').trim();
          publishedAt = String(data.publishedAt ?? '');
        }

        const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
        return {
          currentVersion,
          latestVersion,
          hasUpdate,
          ...(releaseNotes ? { releaseNotes } : {}),
          ...(downloadUrl ? { downloadUrl } : {}),
          ...(publishedAt ? { publishedAt } : {}),
          message: hasUpdate
            ? `发现新版本 v${latestVersion}（当前 v${currentVersion}），点击下方按钮即可下载覆盖安装，原有笔记与论文无损保留。`
            : `当前已是最新版本（v${currentVersion}）。`,
        };
      }
    );

    // Reserved Extension Interfaces
    registrar.handle(
      'extensions:getStatus',
      async (): Promise<ExtensionStatusSnapshot> => ({
        authSession: await this.authAdapter.getSession(),
        friendShareReady: true,
        registeredTranslators: this.pluginRegistry.listTranslators().map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
        })),
      })
    );

    registrar.handle('extensions:exportSanitizedNotePackage', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      const friendShare = new DefaultFriendShareAdapter(adapter);
      return friendShare.exportSanitizedPaperNotePackage(paperId);
    });

    // Translation Plugin (Selection + Single Page + Range + Resumable Full-Text)
    registrar.handle(
      'plugin:translateSelection',
      async (
        _e,
        text: string,
        targetLang: string = 'zh-CN',
        style: TranslationStyle = 'academic',
        providerConfigId?: string,
        options?: SelectionTranslationOptionsInput
      ) => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const explicitId = options?.providerConfigId ?? providerConfigId;
        const { providerConfig } = await this.resolveTaskProvider(
          cfg,
          'selection_translate',
          explicitId
        );
        const [storedGlossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);
        const effectiveGlossary = options?.glossary
          ? mergeGlossaryEntries([...storedGlossary, ...options.glossary])
          : storedGlossary;

        try {
          const result = await this.translatorPlugin.translateSelection(
            text,
            targetLang,
            providerConfig.id,
            style,
            {
              cache,
              glossary: effectiveGlossary,
              skipCache: options?.skipCache,
              forceRefresh: options?.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          return result;
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle('plugin:getPaperTranslation', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.readPaperTranslation(paperId);
    });

    registrar.handle(
      'plugin:translateSinglePage',
      async (_e, input: SinglePageTranslationInput): Promise<PaperFullTranslationCache> => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig } = await this.resolveTaskProvider(
          cfg,
          'paragraph_translate',
          input.providerConfigId
        );
        const [bundle, glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          adapter.getPaperBundle(input.paperId),
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);

        try {
          const entry = await this.translatorPlugin.translateSinglePage(
            bundle.meta,
            input.pageNumber,
            input.pageText,
            {
              targetLang: input.targetLang,
              style: input.style,
              providerConfigId: providerConfig.id,
              cache,
              glossary,
              forceRefresh: input.forceRefresh,
            }
          );
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt);
          const fullText = bundle.extractedText?.fullText || input.pageText;
          return await adapter.updatePaperTranslation(input.paperId, (existing) =>
            existing
              ? {
                  ...existing,
                  page_translations: {
                    ...(existing.page_translations ?? {}),
                    [input.pageNumber]: entry,
                  },
                }
              : {
                  schema_version: TRANSLATION_CACHE_SCHEMA_VERSION,
                  paper_id: input.paperId,
                  target_lang: input.targetLang ?? 'zh-CN',
                  style: input.style ?? 'academic',
                  provider: entry.provider,
                  model: entry.model,
                  source_fingerprint: computeTextFingerprint(fullText),
                  translated_at: entry.translated_at,
                  total_segments: 0,
                  completed_segments: 0,
                  is_complete: false,
                  segments: [],
                  full_translated_text: '',
                  page_translations: {
                    [input.pageNumber]: entry,
                  },
                }
          );
        } catch (err) {
          throw wrapAiError(err);
        }
      }
    );

    registrar.handle(
      'plugin:translateRange',
      async (
        _e,
        paperId: string,
        options: RangeTranslationOptionsInput
      ): Promise<PaperFullTranslationCache> => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig } = await this.resolveTaskProvider(
          cfg,
          'paragraph_translate',
          options?.providerConfigId
        );
        const bundle = await adapter.getPaperBundle(paperId);
        let extracted = bundle.extractedText;
        if (
          !extracted ||
          extracted.layoutVersion !== '2.0.0' ||
          !Array.isArray(extracted.paragraphs) ||
          extracted.paragraphs.length === 0
        ) {
          const ensured = await adapter.ensureStructuredText(paperId);
          if (ensured) {
            extracted = ensured;
          }
        }

        const paragraphsInput =
          extracted?.paragraphs && extracted.paragraphs.length > 0
            ? extracted.paragraphs
            : (extracted?.fullText ?? '');
        const [existing, glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          adapter.readPaperTranslation(paperId),
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);

        this.activeTranslationControllers.get(paperId)?.abort();
        const controller = new AbortController();
        this.activeTranslationControllers.set(paperId, controller);

        try {
          const result = await this.translatorPlugin.translateDocumentRange(
            bundle.meta,
            paragraphsInput,
            {
              ...options,
              providerConfigId: providerConfig.id,
              existingCache: existing,
              cache,
              glossary,
              signal: controller.signal,
              onSegmentDone: async (progress, snapshot) => {
                await adapter.savePaperTranslation(paperId, snapshot);
                const win = this.ctx.getMainWindow();
                if (win && !win.isDestroyed()) {
                  win.webContents.send('plugin:translationProgress', {
                    paperId: progress.paperId,
                    completedSegments: progress.completedSegments,
                    totalSegments: progress.totalSegments,
                  });
                }
              },
            }
          );
          return await adapter.savePaperTranslation(paperId, result);
        } catch (err) {
          if (controller.signal.aborted) {
            const partial = await adapter.readPaperTranslation(paperId);
            if (partial) return partial;
          }
          throw wrapAiError(err);
        } finally {
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt).catch(
            () => undefined
          );
          if (this.activeTranslationControllers.get(paperId) === controller) {
            this.activeTranslationControllers.delete(paperId);
          }
        }
      }
    );

    registrar.handle(
      'plugin:translateFullPaper',
      async (
        _e,
        paperId: string,
        options: FullTranslationOptionsInput = {}
      ): Promise<PaperFullTranslationCache> => {
        const adapter = await this.ensureInitialized();
        const cfg = await adapter.readAppConfig();
        this.aiClient.setOfflineMode(cfg.offline_mode, true);
        const { providerConfig } = await this.resolveTaskProvider(
          cfg,
          'paragraph_translate',
          options.providerConfigId
        );
        const bundle = await adapter.getPaperBundle(paperId);
        let fullText = bundle.extractedText?.fullText || '';
        if (!fullText.trim()) {
          const ensured = await adapter.ensureStructuredText(paperId);
          fullText = ensured?.fullText || '';
        }
        const targetLang = options.targetLang ?? 'zh-CN';
        const style: TranslationStyle = options.style ?? 'academic';
        const existing = await adapter.readPaperTranslation(paperId);

        if (
          !options.forceRefresh &&
          existing &&
          existing.is_complete &&
          existing.source_fingerprint === computeTextFingerprint(fullText) &&
          existing.target_lang === targetLang &&
          (existing.style ?? 'academic') === style
        ) {
          return existing;
        }

        const [glossary, { cache, epoch, initialUpdatedAt }] = await Promise.all([
          adapter.readGlossary(),
          this.loadAiCache(adapter),
        ]);

        this.activeTranslationControllers.get(paperId)?.abort();
        const controller = new AbortController();
        this.activeTranslationControllers.set(paperId, controller);

        try {
          const result = await this.translatorPlugin.translateFullDocument(
            bundle.meta,
            fullText,
            {
              targetLang,
              style,
              providerConfigId: providerConfig.id,
              existingCache: existing,
              cache,
              glossary,
              forceRefresh: options.forceRefresh,
              signal: controller.signal,
              onSegmentDone: async (progress, snapshot) => {
                await adapter.savePaperTranslation(paperId, snapshot);
                const win = this.ctx.getMainWindow();
                if (win && !win.isDestroyed()) {
                  win.webContents.send('plugin:translationProgress', {
                    paperId: progress.paperId,
                    completedSegments: progress.completedSegments,
                    totalSegments: progress.totalSegments,
                  });
                }
              },
            }
          );
          return await adapter.savePaperTranslation(paperId, result);
        } catch (err) {
          if (controller.signal.aborted) {
            const partial = await adapter.readPaperTranslation(paperId);
            if (partial) return partial;
          }
          throw wrapAiError(err);
        } finally {
          await this.persistAiCache(adapter, cache, epoch, initialUpdatedAt).catch(
            () => undefined
          );
          if (this.activeTranslationControllers.get(paperId) === controller) {
            this.activeTranslationControllers.delete(paperId);
          }
        }
      }
    );

    registrar.handle('plugin:cancelFullPaperTranslation', async (_e, paperId: string) => {
      const controller = this.activeTranslationControllers.get(paperId);
      if (controller) {
        controller.abort();
      }
    });

    registrar.handle('plugin:deletePaperTranslation', async (_e, paperId: string) => {
      this.activeTranslationControllers.get(paperId)?.abort();
      const adapter = await this.ensureInitialized();
      await adapter.deletePaperTranslation(paperId);
    });

    // Document Vision Plugin (On-Demand Multimodal Table/Chart/Formula/Garble Parser)
    registrar.handle('plugin:getPaperVisionCache', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.readPaperVisionCache(paperId);
    });

    registrar.handle('plugin:parsePageVision', async (_e, input: PageVisionParseInput) => {
      const adapter = await this.ensureInitialized();
      const bundle = await adapter.getPaperBundle(input.paperId);
      const existingCache = await adapter.readPaperVisionCache(input.paperId);
      try {
        const result = await this.visionPlugin.parsePageImage(bundle.meta, {
          pageNumber: input.pageNumber,
          mode: input.mode,
          imageBase64: input.imageBase64,
          mimeType: input.mimeType,
          imageHash: input.imageHash,
          region: input.region,
          providerConfigId: input.providerConfigId,
          forceRefresh: input.forceRefresh,
          existingCache,
        });
        const savedCache = await adapter.savePaperVisionCache(input.paperId, result.cache);
        return { entry: result.entry, cache: savedCache };
      } catch (err) {
        throw wrapAiError(err);
      }
    });

    registrar.handle('plugin:deletePaperVisionCache', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      await adapter.deletePaperVisionCache(paperId);
    });

    // Whiteboard Persistence (Seewo-style electronic board)
    registrar.handle('whiteboard:list', async () => {
      const adapter = await this.ensureInitialized();
      return adapter.listWhiteboards();
    });
    registrar.handle('whiteboard:read', async (_e, whiteboardId: string) => {
      const adapter = await this.ensureInitialized();
      return adapter.readWhiteboard(whiteboardId);
    });
    registrar.handle('whiteboard:save', async (_e, doc: WhiteboardDocument) => {
      const adapter = await this.ensureInitialized();
      return adapter.saveWhiteboard(doc);
    });
    registrar.handle('whiteboard:delete', async (_e, whiteboardId: string) => {
      const adapter = await this.ensureInitialized();
      await adapter.deleteWhiteboard(whiteboardId);
    });

    // Citation & Markdown / Obsidian Export Plugin
    registrar.handle('plugin:exportPaperCitation', async (_e, paperId: string) => {
      const adapter = await this.ensureInitialized();
      const bundle = await adapter.getPaperBundle(paperId);
      return exportPaperCitation(bundle.meta);
    });

    registrar.handle(
      'plugin:exportPaperNotesMarkdown',
      async (_e, paperId: string, options?: NoteMarkdownExportOptions) => {
        const adapter = await this.ensureInitialized();
        const bundle = await adapter.getPaperBundle(paperId);
        return exportPaperNotesMarkdown(bundle, options);
      }
    );

    registrar.handle(
      'plugin:saveTextExportFile',
      async (_e, suggestedFileName: string, content: string, format: 'md' | 'bib' | 'txt') => {
        const win = this.ctx.getMainWindow();
        const extLabel =
          format === 'bib' ? 'BibTeX 引用文件' : format === 'md' ? 'Markdown / Obsidian 笔记' : '文本文件';
        const dialogOpts: Electron.SaveDialogOptions = {
          title: '导出学术引用 / 结构化笔记',
          defaultPath: suggestedFileName,
          filters: [{ name: extLabel, extensions: [format] }],
        };
        const saved = win
          ? await dialog.showSaveDialog(win, dialogOpts)
          : await dialog.showSaveDialog(dialogOpts);
        if (saved.canceled || !saved.filePath) {
          return { canceled: true };
        }
        await fs.writeFile(saved.filePath, String(content ?? ''), 'utf8');
        return { canceled: false, filePath: saved.filePath };
      }
    );
  }
}

export async function registerDesktopIpcHandlers(
  ctx: IpcRuntimeContext,
  registrar: IpcRegistrar = ipcMain
): Promise<DesktopBackendService> {
  const service = new DesktopBackendService(ctx);
  await service.registerHandlers(registrar);
  return service;
}
