import fs from 'node:fs/promises';
import path from 'node:path';
import {
  allocateNextPaperId,
  buildLibraryIndexFromBundles,
  buildLibraryIndexItem,
  buildPaperDirName,
  buildPaperDirSlug,
  BUILTIN_ECONOMICS_GLOSSARY,
  classifyImportFormat,
  createEmptyAiCacheFile,
  createEmptyAnnotationsFile,
  createEmptyPaperSessionsFile,
  createEmptyPaperVisionCache,
  createEmptyUserNotes,
  isLibraryIndexConsistent,
  isPaperCompleted,
  LIBRARY_INDEX_SCHEMA_VERSION,
  mergeGlossaryEntries,
  reconcileAiUnlockState,
  recalculateStepDurationsFromSessions,
  segmentPlainTextToParagraphs,
  sortLibraryIndexItems,
  TextMarkdownParser,
  withUpdatedCompletionTimestamp,
  type AiCacheFile,
  type AiRefNotes,
  type AppConfig,
  type ExtractedTextCache,
  type GlossaryEntry,
  type ImportPaperInput,
  type ImportPaperSourceInput,
  type LibraryIndex,
  type LibraryIndexItem,
  type PaperAnnotationsFile,
  type PaperBundle,
  type PaperFullTranslationCache,
  type PaperMeta,
  type PaperSessionsFile,
  type PaperVisionCacheFile,
  type ReadingPlan,
  type ReadingSessionRecord,
  type ReadingStepNumber,
  type RollingBatchReport,
  type SecretsFile,
  type StorageAdapter,
  type UserNotes,
  type WhiteboardDocument,
  type WhiteboardListItem,
} from '@anti-economic/core';
import { DocxDocumentParser, EpubDocumentParser } from './docx-epub-parser.js';
import { PdfJsTextExtractor, type PdfTextExtractor } from './pdf-extractor.js';
import { atomicWriteFile, atomicWriteJson, FileWriteQueue, tryReadJson } from './write-queue.js';

export const APP_CONFIG_SCHEMA_VERSION = '1.0.0';

function createDefaultAppConfig(nowIso: string = new Date().toISOString()): AppConfig {
  return {
    schema_version: APP_CONFIG_SCHEMA_VERSION,
    language: 'zh-CN',
    offline_mode: false,
    auto_trigger_rolling_report: false,
    selected_ai_config_id: null,
    custom_icon_rel_path: null,
    ai_providers: [],
    data_dir_mode: 'default',
    updated_at: nowIso,
  };
}

function createDefaultReadingPlan(nowIso: string = new Date().toISOString()): ReadingPlan {
  const start = new Date(nowIso);
  const end = new Date(start.getTime() + 90 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return {
    id: 'default_plan',
    title: '经济学精读入门计划',
    startDate: fmt(start),
    endDate: fmt(end),
    targetPapers: 10,
    weeklyTargetMinutes: 150,
    updatedAt: nowIso,
  };
}

function createDefaultSecretsFile(): SecretsFile {
  return {
    schema_version: '1.0.0',
    encrypted_keys: {},
  };
}

function sanitizeBaseFileName(fileName: string): string {
  const base = path.basename(fileName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base || 'source_document';
}

export interface FsStorageAdapterOptions {
  pdfExtractor?: PdfTextExtractor;
}

export class FsStorageAdapter implements StorageAdapter {
  private readonly rootDir: string;
  private readonly papersDir: string;
  private readonly reportsDir: string;
  private readonly rollingBatchesDir: string;
  private readonly periodReportsDir: string;
  private readonly appConfigPath: string;
  private readonly secretsPath: string;
  private readonly libraryIndexPath: string;
  private readonly readingPlanPath: string;
  private readonly glossaryPath: string;
  private readonly aiCachePath: string;

  private readonly writeQueue = new FileWriteQueue();
  private readonly paperMutationQueue = new FileWriteQueue();
  private readonly textParser = new TextMarkdownParser();
  private readonly docxParser = new DocxDocumentParser();
  private readonly epubParser = new EpubDocumentParser();
  private readonly pdfExtractor: PdfTextExtractor;

  private importChain: Promise<unknown> = Promise.resolve();

  constructor(rootDir: string, options: FsStorageAdapterOptions = {}) {
    this.rootDir = path.resolve(rootDir);
    this.papersDir = path.join(this.rootDir, 'papers');
    this.reportsDir = path.join(this.rootDir, 'reports');
    this.rollingBatchesDir = path.join(this.reportsDir, 'rolling_batches');
    this.periodReportsDir = path.join(this.reportsDir, 'period_reports');
    this.appConfigPath = path.join(this.rootDir, 'app_config.json');
    this.secretsPath = path.join(this.rootDir, 'secrets.enc.json');
    this.libraryIndexPath = path.join(this.rootDir, 'library_index.json');
    this.readingPlanPath = path.join(this.rootDir, 'reading_plan.json');
    this.glossaryPath = path.join(this.rootDir, 'glossary.json');
    this.aiCachePath = path.join(this.rootDir, 'ai_cache.json');
    this.pdfExtractor = options.pdfExtractor ?? new PdfJsTextExtractor();
  }

  getDataRoot(): string {
    return this.rootDir;
  }

  private getPaperDirPaths(dirName: string) {
    const paperDir = path.join(this.papersDir, dirName);
    return {
      paperDir,
      sourceDir: path.join(paperDir, 'source'),
      metaPath: path.join(paperDir, 'meta.json'),
      extractedTextPath: path.join(paperDir, 'extracted_text.json'),
      sessionsPath: path.join(paperDir, 'sessions.json'),
      notesUserPath: path.join(paperDir, 'notes_user.json'),
      notesAiRefPath: path.join(paperDir, 'notes_ai_ref.json'),
      translationZhPath: path.join(paperDir, 'translation_zh.json'),
      annotationsPath: path.join(paperDir, 'annotations.json'),
      visionCachePath: path.join(paperDir, 'vision_cache.json'),
    };
  }

  async initialize(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.mkdir(this.papersDir, { recursive: true });
    await fs.mkdir(this.rollingBatchesDir, { recursive: true });
    await fs.mkdir(this.periodReportsDir, { recursive: true });

    const nowIso = new Date().toISOString();

    const backupCorruptFile = async (filePath: string) => {
      const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
      await fs.copyFile(filePath, backupPath).catch(() => undefined);
    };

    const configRes = await tryReadJson<AppConfig>(this.appConfigPath);
    if (!configRes.exists || !configRes.ok) {
      if (configRes.exists && !configRes.ok) {
        await backupCorruptFile(this.appConfigPath);
      }
      await atomicWriteJson(this.appConfigPath, createDefaultAppConfig(nowIso), this.writeQueue);
    }

    const secretsRes = await tryReadJson<SecretsFile>(this.secretsPath);
    if (!secretsRes.exists || !secretsRes.ok) {
      if (secretsRes.exists && !secretsRes.ok) {
        await backupCorruptFile(this.secretsPath);
      }
      await atomicWriteJson(this.secretsPath, createDefaultSecretsFile(), this.writeQueue);
    }

    const planRes = await tryReadJson<ReadingPlan>(this.readingPlanPath);
    if (!planRes.exists || !planRes.ok) {
      if (planRes.exists && !planRes.ok) {
        await backupCorruptFile(this.readingPlanPath);
      }
      await atomicWriteJson(this.readingPlanPath, createDefaultReadingPlan(nowIso), this.writeQueue);
    }

    await this.readLibraryIndex();
  }

  async readAppConfig(): Promise<AppConfig> {
    const res = await tryReadJson<AppConfig>(this.appConfigPath);
    if (res.ok && res.exists) return res.data;
    const def = createDefaultAppConfig();
    await atomicWriteJson(this.appConfigPath, def, this.writeQueue);
    return def;
  }

  async writeAppConfig(config: AppConfig): Promise<void> {
    const updated: AppConfig = {
      ...config,
      updated_at: new Date().toISOString(),
    };
    await atomicWriteJson(this.appConfigPath, updated, this.writeQueue);
  }

  async readReadingPlan(): Promise<ReadingPlan> {
    const res = await tryReadJson<ReadingPlan>(this.readingPlanPath);
    if (res.ok && res.exists) return res.data;
    const def = createDefaultReadingPlan();
    await atomicWriteJson(this.readingPlanPath, def, this.writeQueue);
    return def;
  }

  async writeReadingPlan(plan: ReadingPlan): Promise<void> {
    const updated: ReadingPlan = {
      ...plan,
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(this.readingPlanPath, updated, this.writeQueue);
  }

  private async listActualPaperDirNames(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.papersDir, { withFileTypes: true });
      const dirEntries = entries.filter((e) => e.isDirectory());
      const checks = await Promise.all(
        dirEntries.map(async (entry) => {
          const metaCheck = await tryReadJson<PaperMeta>(
            path.join(this.papersDir, entry.name, 'meta.json')
          );
          return metaCheck.ok && metaCheck.exists ? entry.name : null;
        })
      );
      return checks.filter((name): name is string => name !== null);
    } catch {
      return [];
    }
  }

  async readLibraryIndex(): Promise<LibraryIndex> {
    const indexRes = await tryReadJson<LibraryIndex>(this.libraryIndexPath);
    const actualDirs = await this.listActualPaperDirNames();
    if (indexRes.ok && indexRes.exists && isLibraryIndexConsistent(indexRes.data, actualDirs)) {
      return indexRes.data;
    }
    return this.rebuildLibraryIndex();
  }

  async rebuildLibraryIndex(): Promise<LibraryIndex> {
    return this.writeQueue.enqueue(this.libraryIndexPath, async () => {
      const dirs = await this.listActualPaperDirNames();
      const bundles: Array<{ meta: PaperMeta; notes: UserNotes; sessions: PaperSessionsFile }> = [];

      for (const dirName of dirs) {
        const paths = this.getPaperDirPaths(dirName);
        const metaRes = await tryReadJson<PaperMeta>(paths.metaPath);
        if (!metaRes.ok || !metaRes.exists) continue;
        const meta = metaRes.data;

        const notesRes = await tryReadJson<UserNotes>(paths.notesUserPath);
        let notes =
          notesRes.ok && notesRes.exists ? notesRes.data : createEmptyUserNotes(meta.created_at);
        if (isPaperCompleted(notes) && !notes.first_completed_at) {
          notes = {
            ...notes,
            first_completed_at: notes.updated_at || meta.updated_at || new Date().toISOString(),
          };
        }

        const sessRes = await tryReadJson<PaperSessionsFile>(paths.sessionsPath);
        const sessions =
          sessRes.ok && sessRes.exists
            ? sessRes.data
            : createEmptyPaperSessionsFile(meta.paper_id, meta.created_at);

        bundles.push({ meta, notes, sessions });
      }

      const rebuilt = buildLibraryIndexFromBundles(bundles);
      const json = `${JSON.stringify(rebuilt, null, 2)}\n`;
      await atomicWriteFile(this.libraryIndexPath, json);
      return rebuilt;
    });
  }

  private async upsertIndexItem(item: LibraryIndexItem): Promise<void> {
    await this.writeQueue.enqueue(this.libraryIndexPath, async () => {
      const res = await tryReadJson<LibraryIndex>(this.libraryIndexPath);
      const current =
        res.ok && res.exists && Array.isArray(res.data.papers)
          ? res.data
          : {
              schema_version: LIBRARY_INDEX_SCHEMA_VERSION,
              updated_at: new Date().toISOString(),
              papers: [],
            };

      const filtered = current.papers.filter((p) => p.paper_id !== item.paper_id);
      filtered.push(item);

      const nextIndex: LibraryIndex = {
        schema_version: current.schema_version || LIBRARY_INDEX_SCHEMA_VERSION,
        updated_at: new Date().toISOString(),
        papers: sortLibraryIndexItems(filtered),
      };
      await atomicWriteFile(this.libraryIndexPath, `${JSON.stringify(nextIndex, null, 2)}\n`);
    });
  }

  async listPapers(): Promise<LibraryIndexItem[]> {
    const idx = await this.readLibraryIndex();
    return idx.papers;
  }

  private async resolvePaperDirName(paperId: string): Promise<string> {
    const indexRes = await tryReadJson<LibraryIndex>(this.libraryIndexPath);
    if (indexRes.ok && indexRes.exists && Array.isArray(indexRes.data.papers)) {
      const found = indexRes.data.papers.find((p) => p.paper_id === paperId);
      if (found) {
        const metaCheck = await tryReadJson<PaperMeta>(
          path.join(this.papersDir, found.dir_name, 'meta.json')
        );
        if (metaCheck.ok && metaCheck.exists) {
          return found.dir_name;
        }
      }
    }

    const dirs = await this.listActualPaperDirNames();
    for (const dirName of dirs) {
      const metaRes = await tryReadJson<PaperMeta>(path.join(this.papersDir, dirName, 'meta.json'));
      if (metaRes.ok && metaRes.exists && metaRes.data.paper_id === paperId) {
        return dirName;
      }
    }

    throw new Error(`Paper not found: ${paperId}`);
  }

  async getPaperBundle(paperId: string): Promise<PaperBundle> {
    const dirName = await this.resolvePaperDirName(paperId);
    const paths = this.getPaperDirPaths(dirName);

    const metaRes = await tryReadJson<PaperMeta>(paths.metaPath);
    if (!metaRes.ok || !metaRes.exists) {
      throw new Error(`Corrupted or missing meta.json for paper ${paperId}`);
    }

    const [notesRes, aiRes, sessRes, extRes, annRes] = await Promise.all([
      tryReadJson<UserNotes>(paths.notesUserPath),
      tryReadJson<AiRefNotes | null>(paths.notesAiRefPath),
      tryReadJson<PaperSessionsFile>(paths.sessionsPath),
      tryReadJson<ExtractedTextCache | null>(paths.extractedTextPath),
      tryReadJson<PaperAnnotationsFile | null>(paths.annotationsPath),
    ]);

    let notesUser =
      notesRes.ok && notesRes.exists
        ? notesRes.data
        : createEmptyUserNotes(metaRes.data.created_at);
    if (isPaperCompleted(notesUser) && !notesUser.first_completed_at) {
      notesUser = {
        ...notesUser,
        first_completed_at:
          notesUser.updated_at || metaRes.data.updated_at || new Date().toISOString(),
      };
    }

    return {
      meta: metaRes.data,
      notesUser,
      notesAiRef: aiRes.ok && aiRes.exists ? aiRes.data : null,
      sessions:
        sessRes.ok && sessRes.exists
          ? sessRes.data
          : createEmptyPaperSessionsFile(paperId, metaRes.data.created_at),
      extractedText: extRes.ok && extRes.exists ? extRes.data : null,
      ...(annRes.ok && annRes.exists && annRes.data ? { annotations: annRes.data } : {}),
    };
  }

  private async extractSourceContent(
    source: ImportPaperSourceInput,
    bytes: Uint8Array
  ): Promise<ExtractedTextCache> {
    const strategy = classifyImportFormat(source.sourceType);

    if (source.sourceType === 'md' || source.sourceType === 'txt') {
      const parsed = await this.textParser.parse(bytes, source.fileName);
      return {
        hasTextLayer: parsed.hasTextLayer,
        fullText: parsed.fullText,
        pageCount: parsed.pageCount,
        pages: parsed.pages,
        paragraphs: parsed.paragraphs,
        processingStrategy: parsed.processingStrategy ?? strategy,
        layoutVersion: parsed.layoutVersion ?? '2.0.0',
        extractedAt: new Date().toISOString(),
      };
    }

    if (source.sourceType === 'pdf') {
      const extracted = await this.pdfExtractor.extract(bytes);
      return {
        ...extracted,
        processingStrategy: extracted.processingStrategy ?? strategy,
      };
    }

    if (source.sourceType === 'docx') {
      try {
        const parsed = await this.docxParser.parse(bytes, source.fileName);
        return {
          hasTextLayer: parsed.hasTextLayer,
          fullText: parsed.fullText,
          pageCount: parsed.pageCount,
          pages: parsed.pages,
          paragraphs: parsed.paragraphs,
          processingStrategy: parsed.processingStrategy ?? strategy,
          layoutVersion: parsed.layoutVersion ?? '2.0.0',
          extractedAt: new Date().toISOString(),
          ...(parsed.warning ? { warning: parsed.warning } : {}),
        };
      } catch (err) {
        return {
          hasTextLayer: false,
          fullText: '',
          pageCount: 0,
          processingStrategy: strategy,
          extractedAt: new Date().toISOString(),
          warning: err instanceof Error ? `DOCX 解析失败：${err.message}` : 'DOCX 解析失败',
        };
      }
    }

    if (source.sourceType === 'epub') {
      try {
        const parsed = await this.epubParser.parse(bytes, source.fileName);
        return {
          hasTextLayer: parsed.hasTextLayer,
          fullText: parsed.fullText,
          pageCount: parsed.pageCount,
          pages: parsed.pages,
          paragraphs: parsed.paragraphs,
          processingStrategy: parsed.processingStrategy ?? strategy,
          layoutVersion: parsed.layoutVersion ?? '2.0.0',
          extractedAt: new Date().toISOString(),
          ...(parsed.warning ? { warning: parsed.warning } : {}),
        };
      } catch (err) {
        return {
          hasTextLayer: false,
          fullText: '',
          pageCount: 0,
          processingStrategy: strategy,
          extractedAt: new Date().toISOString(),
          warning: err instanceof Error ? `EPUB 解析失败：${err.message}` : 'EPUB 解析失败',
        };
      }
    }

    return {
      hasTextLayer: false,
      fullText: '',
      pageCount: 0,
      processingStrategy: strategy,
      extractedAt: new Date().toISOString(),
      warning: `暂不支持解析 ${String(source.sourceType).toUpperCase()} 格式。`,
    };
  }

  private async resolveSourceBytes(source: ImportPaperSourceInput): Promise<Uint8Array> {
    if (source.bytes) {
      return source.bytes;
    }
    if (source.sourcePath) {
      const buf = await fs.readFile(source.sourcePath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    throw new Error('ImportPaperSourceInput requires either bytes or sourcePath');
  }

  async importPaper(input: ImportPaperInput): Promise<PaperBundle> {
    const run = this.importChain
      .catch(() => undefined)
      .then(() => this.importPaperInternal(input));
    this.importChain = run;
    return run;
  }

  private async importPaperInternal(input: ImportPaperInput): Promise<PaperBundle> {
    await fs.mkdir(this.papersDir, { recursive: true });
    const existingDirs = await this.listActualPaperDirNames();
    const existingIds: string[] = [];

    for (const dirName of existingDirs) {
      const m = await tryReadJson<PaperMeta>(path.join(this.papersDir, dirName, 'meta.json'));
      if (m.ok && m.exists) {
        existingIds.push(m.data.paper_id);
      }
    }

    const paperId = allocateNextPaperId(existingIds);
    const slug = buildPaperDirSlug({
      title: input.title,
      author: input.author,
      year: input.year,
      chinese_title: input.chinese_title,
    });
    const dirName = buildPaperDirName(paperId, slug);
    const paths = this.getPaperDirPaths(dirName);

    await fs.mkdir(paths.paperDir, { recursive: true });
    await fs.mkdir(paths.sourceDir, { recursive: true });

    const nowIso = new Date().toISOString();
    let sourceRelPath: string | null = null;
    let sourceType: PaperMeta['source_type'] = 'none';
    let extractedText: ExtractedTextCache = {
      hasTextLayer: false,
      fullText: '',
      pageCount: 0,
    };

    if (input.sourceFile) {
      const bytes = await this.resolveSourceBytes(input.sourceFile);
      const safeFileName = sanitizeBaseFileName(input.sourceFile.fileName);
      const destFilePath = path.join(paths.sourceDir, safeFileName);
      await this.writeQueue.enqueue(destFilePath, () => atomicWriteFile(destFilePath, bytes));
      sourceRelPath = `source/${safeFileName}`;
      sourceType = input.sourceFile.sourceType;
      extractedText = await this.extractSourceContent(input.sourceFile, bytes);
    }

    const meta: PaperMeta = {
      paper_id: paperId,
      dir_name: dirName,
      preset_id: input.preset_id ?? null,
      title: input.title,
      chinese_title: input.chinese_title ?? '',
      author: input.author,
      year: input.year,
      journal: input.journal ?? '',
      nobel_laureate_work: input.nobel_laureate_work ?? false,
      nobel_year: input.nobel_year ?? null,
      is_jep_open_access: input.is_jep_open_access ?? false,
      free_access_hint: input.free_access_hint ?? '',
      tier: input.tier ?? '',
      tier_code: input.tier_code ?? 'custom',
      math_level: input.math_level ?? '',
      math_level_score: input.math_level_score ?? 0,
      suggested_stage: input.suggested_stage ?? '自定义导入',
      suggested_order: input.suggested_order ?? null,
      tags: input.tags ? [...input.tags] : [],
      reason: input.reason ?? '',
      source_rel_path: sourceRelPath,
      source_type: sourceType,
      current_step: 0,
      created_at: nowIso,
      updated_at: nowIso,
      last_opened_at: null,
    };

    const notesUser = createEmptyUserNotes(nowIso);
    const sessions = createEmptyPaperSessionsFile(paperId, nowIso);

    await Promise.all([
      atomicWriteJson(paths.metaPath, meta, this.writeQueue),
      atomicWriteJson(paths.extractedTextPath, extractedText, this.writeQueue),
      atomicWriteJson(paths.sessionsPath, sessions, this.writeQueue),
      atomicWriteJson(paths.notesUserPath, notesUser, this.writeQueue),
      atomicWriteJson(paths.notesAiRefPath, null, this.writeQueue),
    ]);

    const indexItem = buildLibraryIndexItem(meta, notesUser, sessions);
    await this.upsertIndexItem(indexItem);

    return {
      meta,
      notesUser,
      notesAiRef: null,
      sessions,
      extractedText,
    };
  }

  async attachSourceToPaper(
    paperId: string,
    source: ImportPaperSourceInput
  ): Promise<PaperBundle> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      await fs.mkdir(paths.sourceDir, { recursive: true });

      const bytes = await this.resolveSourceBytes(source);
      const safeFileName = sanitizeBaseFileName(source.fileName);
      const destFilePath = path.join(paths.sourceDir, safeFileName);
      await this.writeQueue.enqueue(destFilePath, () => atomicWriteFile(destFilePath, bytes));

      const extractedText = await this.extractSourceContent(source, bytes);
      const updatedMeta: PaperMeta = {
        ...bundle.meta,
        source_rel_path: `source/${safeFileName}`,
        source_type: source.sourceType,
        updated_at: new Date().toISOString(),
      };

      await Promise.all([
        atomicWriteJson(paths.metaPath, updatedMeta, this.writeQueue),
        atomicWriteJson(paths.extractedTextPath, extractedText, this.writeQueue),
        fs.unlink(paths.translationZhPath).catch(() => undefined),
      ]);

      const indexItem = buildLibraryIndexItem(updatedMeta, bundle.notesUser, bundle.sessions);
      await this.upsertIndexItem(indexItem);

      return {
        ...bundle,
        meta: updatedMeta,
        extractedText,
      };
    });
  }

  async readPaperSourceBytes(paperId: string): Promise<Uint8Array | null> {
    const bundle = await this.getPaperBundle(paperId);
    if (!bundle.meta.source_rel_path) return null;

    const paths = this.getPaperDirPaths(bundle.meta.dir_name);
    const resolved = path.resolve(paths.paperDir, bundle.meta.source_rel_path);
    const rel = path.relative(paths.paperDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Invalid source_rel_path traversal detected');
    }

    try {
      const buf = await fs.readFile(resolved);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT') return null;
      throw err;
    }
  }

  async savePaperMeta(paperId: string, meta: PaperMeta): Promise<PaperMeta> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      const updated: PaperMeta = {
        ...meta,
        paper_id: bundle.meta.paper_id,
        dir_name: bundle.meta.dir_name,
        updated_at: new Date().toISOString(),
      };
      await atomicWriteJson(paths.metaPath, updated, this.writeQueue);
      const indexItem = buildLibraryIndexItem(updated, bundle.notesUser, bundle.sessions);
      await this.upsertIndexItem(indexItem);
      return updated;
    });
  }

  async saveUserNotes(
    paperId: string,
    notes: UserNotes
  ): Promise<{ notes: UserNotes; indexItem: LibraryIndexItem }> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      const nowIso = new Date().toISOString();
      const updatedNotes = withUpdatedCompletionTimestamp(notes, nowIso);

      await atomicWriteJson(paths.notesUserPath, updatedNotes, this.writeQueue);

      if (bundle.notesAiRef) {
        const reconciled = reconcileAiUnlockState(updatedNotes, bundle.notesAiRef);
        await atomicWriteJson(paths.notesAiRefPath, reconciled, this.writeQueue);
      }

      const indexItem = buildLibraryIndexItem(bundle.meta, updatedNotes, bundle.sessions);
      await this.upsertIndexItem(indexItem);

      return {
        notes: updatedNotes,
        indexItem,
      };
    });
  }

  async saveAiRefNotes(paperId: string, aiRef: AiRefNotes): Promise<AiRefNotes> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      const reconciled = reconcileAiUnlockState(bundle.notesUser, {
        ...aiRef,
        paper_id: bundle.meta.paper_id,
      });
      await atomicWriteJson(paths.notesAiRefPath, reconciled, this.writeQueue);
      return reconciled;
    });
  }

  async appendReadingSessions(
    paperId: string,
    newSessions: ReadingSessionRecord[],
    stepIncrements?: Partial<Record<ReadingStepNumber, number>>
  ): Promise<PaperSessionsFile> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);

      const updatedSessions = await this.writeQueue.enqueue(paths.sessionsPath, async () => {
        const sessRes = await tryReadJson<PaperSessionsFile>(paths.sessionsPath);
        const current =
          sessRes.ok && sessRes.exists
            ? sessRes.data
            : createEmptyPaperSessionsFile(paperId);

        const mergedList = [...current.sessions, ...newSessions];
        const nextStepMap = { ...current.step_durations_seconds };

        if (stepIncrements) {
          for (const [k, delta] of Object.entries(stepIncrements)) {
            const stepNum = Number(k) as ReadingStepNumber;
            if (typeof delta === 'number' && delta > 0) {
              nextStepMap[stepNum] = (nextStepMap[stepNum] ?? 0) + Math.round(delta);
            }
          }
        } else {
          for (const s of newSessions) {
            nextStepMap[s.step] =
              (nextStepMap[s.step] ?? 0) + Math.max(0, Math.round(s.duration_seconds));
          }
        }

        const nextFile: PaperSessionsFile = {
          paper_id: paperId,
          step_durations_seconds: nextStepMap,
          sessions: mergedList,
          updated_at: new Date().toISOString(),
        };
        await atomicWriteFile(paths.sessionsPath, `${JSON.stringify(nextFile, null, 2)}\n`);
        return nextFile;
      });

      const indexItem = buildLibraryIndexItem(bundle.meta, bundle.notesUser, updatedSessions);
      await this.upsertIndexItem(indexItem);
      return updatedSessions;
    });
  }

  async saveSessionsFile(
    paperId: string,
    sessionsFile: PaperSessionsFile
  ): Promise<PaperSessionsFile> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);

      const nextFile: PaperSessionsFile = {
        paper_id: paperId,
        sessions: [...sessionsFile.sessions],
        step_durations_seconds: recalculateStepDurationsFromSessions(sessionsFile.sessions),
        updated_at: new Date().toISOString(),
      };

      await atomicWriteJson(paths.sessionsPath, nextFile, this.writeQueue);
      const indexItem = buildLibraryIndexItem(bundle.meta, bundle.notesUser, nextFile);
      await this.upsertIndexItem(indexItem);
      return nextFile;
    });
  }

  async saveExtractedText(
    paperId: string,
    extracted: ExtractedTextCache
  ): Promise<ExtractedTextCache> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      await atomicWriteJson(paths.extractedTextPath, extracted, this.writeQueue);
      return extracted;
    });
  }

  async markPaperOpened(
    paperId: string,
    openedAtIso: string = new Date().toISOString()
  ): Promise<PaperMeta> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      const updated: PaperMeta = {
        ...bundle.meta,
        last_opened_at: openedAtIso,
        current_step: bundle.meta.current_step === 0 ? 1 : bundle.meta.current_step,
        updated_at: new Date().toISOString(),
      };
      await atomicWriteJson(paths.metaPath, updated, this.writeQueue);
      const indexItem = buildLibraryIndexItem(updated, bundle.notesUser, bundle.sessions);
      await this.upsertIndexItem(indexItem);
      return updated;
    });
  }

  async listRollingBatchReports(): Promise<RollingBatchReport[]> {
    try {
      const files = await fs.readdir(this.rollingBatchesDir);
      const reports: RollingBatchReport[] = [];
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const res = await tryReadJson<RollingBatchReport>(
          path.join(this.rollingBatchesDir, file)
        );
        if (res.ok && res.exists) {
          reports.push(res.data);
        }
      }
      return reports.sort((a, b) => a.batch_index - b.batch_index);
    } catch {
      return [];
    }
  }

  async saveRollingBatchReport(report: RollingBatchReport): Promise<void> {
    const fileName = `batch_${String(report.batch_index).padStart(3, '0')}.json`;
    const filePath = path.join(this.rollingBatchesDir, fileName);
    await atomicWriteJson(filePath, report, this.writeQueue);
  }

  async readPaperSessions(paperId: string): Promise<PaperSessionsFile> {
    const dirName = await this.resolvePaperDirName(paperId);
    const paths = this.getPaperDirPaths(dirName);
    const sessRes = await tryReadJson<PaperSessionsFile>(paths.sessionsPath);
    if (sessRes.ok && sessRes.exists && sessRes.data) {
      return sessRes.data;
    }
    return createEmptyPaperSessionsFile(paperId);
  }

  async readPaperTranslation(paperId: string): Promise<PaperFullTranslationCache | null> {
    const dirName = await this.resolvePaperDirName(paperId);
    const paths = this.getPaperDirPaths(dirName);
    const res = await tryReadJson<PaperFullTranslationCache>(paths.translationZhPath);
    return res.ok && res.exists ? res.data : null;
  }

  async updatePaperTranslation(
    paperId: string,
    updater: (existing: PaperFullTranslationCache | null) => PaperFullTranslationCache
  ): Promise<PaperFullTranslationCache> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      const res = await tryReadJson<PaperFullTranslationCache>(paths.translationZhPath);
      const existing = res.ok && res.exists ? res.data : null;
      const next = updater(existing);
      const payload: PaperFullTranslationCache = {
        ...next,
        paper_id: paperId,
      };
      await atomicWriteJson(paths.translationZhPath, payload, this.writeQueue);
      return payload;
    });
  }

  async savePaperTranslation(
    paperId: string,
    cache: PaperFullTranslationCache
  ): Promise<PaperFullTranslationCache> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      const payload: PaperFullTranslationCache = {
        ...cache,
        paper_id: paperId,
      };
      await atomicWriteJson(paths.translationZhPath, payload, this.writeQueue);
      return payload;
    });
  }

  async deletePaperTranslation(paperId: string): Promise<void> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      await this.writeQueue.enqueue(paths.translationZhPath, async () => {
        await fs.unlink(paths.translationZhPath).catch(() => undefined);
      });
    });
  }

  async readPaperAnnotations(paperId: string): Promise<PaperAnnotationsFile> {
    const dirName = await this.resolvePaperDirName(paperId);
    const paths = this.getPaperDirPaths(dirName);
    const res = await tryReadJson<PaperAnnotationsFile>(paths.annotationsPath);
    if (res.ok && res.exists && res.data && Array.isArray(res.data.items)) {
      return res.data;
    }
    return createEmptyAnnotationsFile(paperId);
  }

  async savePaperAnnotations(
    paperId: string,
    annotations: PaperAnnotationsFile
  ): Promise<PaperAnnotationsFile> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      const payload: PaperAnnotationsFile = {
        schema_version: '1.0.0',
        paper_id: paperId,
        items: Array.isArray(annotations.items) ? annotations.items : [],
        ...(Array.isArray(annotations.inkStrokes) && annotations.inkStrokes.length > 0
          ? { inkStrokes: annotations.inkStrokes }
          : {}),
        ...(Array.isArray(annotations.freeNotes) && annotations.freeNotes.length > 0
          ? { freeNotes: annotations.freeNotes }
          : {}),
        updated_at: new Date().toISOString(),
      };
      await atomicWriteJson(paths.annotationsPath, payload, this.writeQueue);
      return payload;
    });
  }

  async readPaperVisionCache(paperId: string): Promise<PaperVisionCacheFile> {
    const dirName = await this.resolvePaperDirName(paperId);
    const paths = this.getPaperDirPaths(dirName);
    const res = await tryReadJson<PaperVisionCacheFile>(paths.visionCachePath);
    if (res.ok && res.exists && res.data && res.data.pages && typeof res.data.pages === 'object') {
      return res.data;
    }
    return createEmptyPaperVisionCache(paperId);
  }

  async savePaperVisionCache(
    paperId: string,
    cache: PaperVisionCacheFile
  ): Promise<PaperVisionCacheFile> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      const payload: PaperVisionCacheFile = {
        schema_version: '1.0.0',
        paper_id: paperId,
        pages: cache.pages && typeof cache.pages === 'object' ? cache.pages : {},
        updated_at: new Date().toISOString(),
      };
      await atomicWriteJson(paths.visionCachePath, payload, this.writeQueue);
      return payload;
    });
  }

  async deletePaperVisionCache(paperId: string): Promise<void> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const dirName = await this.resolvePaperDirName(paperId);
      const paths = this.getPaperDirPaths(dirName);
      await this.writeQueue.enqueue(paths.visionCachePath, async () => {
        await fs.unlink(paths.visionCachePath).catch(() => undefined);
      });
    });
  }

  async ensureStructuredText(paperId: string): Promise<ExtractedTextCache | null> {
    return this.paperMutationQueue.enqueue(paperId, async () => {
      const bundle = await this.getPaperBundle(paperId);
      const existing = bundle.extractedText;
      if (
        existing?.layoutVersion === '2.0.0' &&
        (Array.isArray(existing.paragraphs) || !existing.hasTextLayer)
      ) {
        return existing;
      }

      const paths = this.getPaperDirPaths(bundle.meta.dir_name);
      if (bundle.meta.source_type !== 'none' && bundle.meta.source_rel_path) {
        const bytes = await this.readPaperSourceBytes(paperId);
        if (bytes && bytes.byteLength > 0) {
          const reExtracted = await this.extractSourceContent(
            {
              fileName: path.basename(bundle.meta.source_rel_path),
              sourceType: bundle.meta.source_type,
              bytes,
            },
            bytes
          );
          await atomicWriteJson(paths.extractedTextPath, reExtracted, this.writeQueue);
          return reExtracted;
        }
      }

      if (!existing) {
        return null;
      }

      const paragraphs = segmentPlainTextToParagraphs(existing.fullText || '');
      const strategy =
        bundle.meta.source_type !== 'none'
          ? classifyImportFormat(bundle.meta.source_type)
          : 'direct_structured_editable';

      const pages =
        existing.pages && existing.pages.length > 0
          ? existing.pages.map((p, idx) => {
              if (p.blocks && p.blocks.length > 0) return p;
              const pageParas =
                existing.pages!.length === 1
                  ? paragraphs
                  : segmentPlainTextToParagraphs(p.text || '');
              return {
                ...p,
                blocks: pageParas.map((para, bIdx) => ({
                  id: `p${p.pageNumber}_b${bIdx + 1}`,
                  pageNumber: p.pageNumber,
                  blockType: para.blockType,
                  paragraphIndex: idx === 0 ? para.index : undefined,
                  text: para.text,
                })),
              };
            })
          : [
              {
                pageNumber: 1,
                text: existing.fullText,
                blocks: paragraphs.map((para, bIdx) => ({
                  id: `p1_b${bIdx + 1}`,
                  pageNumber: 1,
                  blockType: para.blockType,
                  paragraphIndex: para.index,
                  text: para.text,
                })),
              },
            ];

      const upgraded: ExtractedTextCache = {
        ...existing,
        pages,
        paragraphs,
        processingStrategy: existing.processingStrategy ?? strategy,
        layoutVersion: '2.0.0',
        extractedAt: existing.extractedAt ?? new Date().toISOString(),
      };
      await atomicWriteJson(paths.extractedTextPath, upgraded, this.writeQueue);
      return upgraded;
    });
  }

  async readGlossary(): Promise<GlossaryEntry[]> {
    const res = await tryReadJson<GlossaryEntry[] | { entries?: GlossaryEntry[] }>(
      this.glossaryPath
    );
    if (!res.ok || !res.exists || !res.data) {
      return mergeGlossaryEntries([]);
    }
    const rawList = Array.isArray(res.data)
      ? res.data
      : Array.isArray(res.data.entries)
        ? res.data.entries
        : [];
    return mergeGlossaryEntries(rawList);
  }

  async saveGlossary(entries: GlossaryEntry[]): Promise<GlossaryEntry[]> {
    const builtinByKey = new Map<string, GlossaryEntry>();
    for (const item of BUILTIN_ECONOMICS_GLOSSARY) {
      builtinByKey.set(item.term_en.trim().toLowerCase(), item);
    }

    const customOverrides: GlossaryEntry[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry.term_en !== 'string' || typeof entry.term_zh !== 'string') {
        continue;
      }
      const termEn = entry.term_en.trim();
      const termZh = entry.term_zh.trim();
      if (!termEn || !termZh) continue;
      const builtin = builtinByKey.get(termEn.toLowerCase());
      const isIdenticalBuiltin =
        builtin &&
        builtin.term_zh === termZh &&
        (builtin.note ?? '') === (entry.note?.trim() ?? '') &&
        (builtin.domain ?? '') === (entry.domain?.trim() ?? '');
      if (!isIdenticalBuiltin) {
        customOverrides.push({
          term_en: termEn,
          term_zh: termZh,
          ...(entry.note?.trim() ? { note: entry.note.trim() } : {}),
          ...(entry.domain?.trim() ? { domain: entry.domain.trim() } : {}),
        });
      }
    }

    await atomicWriteJson(this.glossaryPath, customOverrides, this.writeQueue);
    return mergeGlossaryEntries(customOverrides);
  }

  async readAiCache(): Promise<AiCacheFile> {
    const res = await tryReadJson<AiCacheFile>(this.aiCachePath);
    if (res.ok && res.exists && res.data && Array.isArray(res.data.entries)) {
      return res.data;
    }
    return createEmptyAiCacheFile();
  }

  async saveAiCache(cacheFile: AiCacheFile): Promise<void> {
    const payload: AiCacheFile = {
      schema_version: '1.0.0',
      max_entries: cacheFile.max_entries > 0 ? cacheFile.max_entries : 2000,
      entries: Array.isArray(cacheFile.entries) ? cacheFile.entries : [],
      updated_at: new Date().toISOString(),
    };
    await atomicWriteJson(this.aiCachePath, payload, this.writeQueue);
  }

  async clearAiCache(): Promise<void> {
    await atomicWriteJson(this.aiCachePath, createEmptyAiCacheFile(), this.writeQueue);
  }

  private get whiteboardsDir(): string {
    return path.join(this.rootDir, 'whiteboards');
  }

  private resolveWhiteboardPath(whiteboardId: string): string {
    const safeId = whiteboardId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) {
      throw new Error('无效的白板 ID');
    }
    return path.join(this.whiteboardsDir, `${safeId}.json`);
  }

  async listWhiteboards(): Promise<WhiteboardListItem[]> {
    await fs.mkdir(this.whiteboardsDir, { recursive: true });
    const entries = await fs.readdir(this.whiteboardsDir).catch(() => []);
    const list: WhiteboardListItem[] = [];
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      const res = await tryReadJson<WhiteboardDocument>(path.join(this.whiteboardsDir, file));
      if (res.ok && res.exists && res.data && res.data.id) {
        list.push({
          id: res.data.id,
          name: res.data.name || '未命名白板',
          pageCount: Array.isArray(res.data.pages) ? res.data.pages.length : 1,
          linkedPaperId: res.data.linkedPaperId ?? null,
          created_at: res.data.created_at,
          updated_at: res.data.updated_at,
        });
      }
    }
    return list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  async readWhiteboard(whiteboardId: string): Promise<WhiteboardDocument | null> {
    const filePath = this.resolveWhiteboardPath(whiteboardId);
    const res = await tryReadJson<WhiteboardDocument>(filePath);
    if (res.ok && res.exists && res.data && Array.isArray(res.data.pages)) {
      return res.data;
    }
    return null;
  }

  async saveWhiteboard(doc: WhiteboardDocument): Promise<WhiteboardDocument> {
    await fs.mkdir(this.whiteboardsDir, { recursive: true });
    const safeId = doc.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') || `wb_${Date.now().toString(36)}`;
    const now = new Date().toISOString();
    const payload: WhiteboardDocument = {
      schema_version: '1.0.0',
      id: safeId,
      name: (doc.name || '').trim() || '未命名白板',
      linkedPaperId: doc.linkedPaperId ?? null,
      pages: Array.isArray(doc.pages) && doc.pages.length > 0 ? doc.pages : [],
      created_at: doc.created_at || now,
      updated_at: now,
    };
    const filePath = this.resolveWhiteboardPath(safeId);
    await atomicWriteJson(filePath, payload, this.writeQueue);
    return payload;
  }

  async deleteWhiteboard(whiteboardId: string): Promise<void> {
    const filePath = this.resolveWhiteboardPath(whiteboardId);
    await this.writeQueue.enqueue(filePath, async () => {
      await fs.unlink(filePath).catch(() => undefined);
    });
  }
}
