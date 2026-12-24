import { AiResponseCache, buildAiCacheKey } from '../ai/cache.js';
import { AiClient, parseAiJsonResponse } from '../ai/client.js';
import {
  computeGlossaryHash,
  formatGlossaryPromptBlock,
  matchRelevantGlossaryEntries,
  mergeGlossaryEntries,
} from '../ai/glossary.js';
import { stripPromptEcho, wrapSourceTextForPrompt } from '../ai/output-guard.js';
import {
  buildTaskSystemPrompt,
  extractTailContextSentence,
  TASK_DEFAULT_CALL_PARAMS,
} from '../ai/prompts.js';
import { segmentPlainTextToParagraphs } from '../parser/paragraph-segmenter.js';
import { assessPdfPageTextQuality } from '../parser/pdf-layout.js';
import type {
  AiProviderConfig,
  EconomicsTermNote,
  GlossaryEntry,
  PaperFullTranslationCache,
  PaperMeta,
  PaperPageTranslationEntry,
  PaperParagraphTranslation,
  PaperTranslationSegment,
  PluginAdapterRegistry,
  RangeTranslationOptionsInput,
  StructuredParagraph,
  TranslationRangeRecord,
  TranslationResult,
  TranslationStyle,
  TranslatorPlugin,
} from '../types/index.js';

export const TRANSLATION_CACHE_SCHEMA_VERSION = '1.2.0';
export const DEFAULT_TRANSLATION_CHUNK_CHARS = 2200;

export function getTranslationVariantKey(
  targetLang: string = 'zh-CN',
  style: TranslationStyle = 'academic'
): string {
  return `${targetLang.trim() || 'zh-CN'}::${style}`;
}

export class InMemoryPluginRegistry implements PluginAdapterRegistry {
  private readonly translators = new Map<string, TranslatorPlugin>();

  registerTranslator(plugin: TranslatorPlugin): void {
    if (!plugin.id || !plugin.name) {
      throw new Error('TranslatorPlugin must provide non-empty id and name');
    }
    this.translators.set(plugin.id, plugin);
  }

  unregisterTranslator(pluginId: string): boolean {
    return this.translators.delete(pluginId);
  }

  getTranslator(pluginId: string): TranslatorPlugin | undefined {
    return this.translators.get(pluginId);
  }

  listTranslators(): TranslatorPlugin[] {
    return Array.from(this.translators.values());
  }
}

export function computeTextFingerprint(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${normalized.length}_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function splitOversizedParagraph(paragraph: string, maxChunkChars: number): string[] {
  const sentences = paragraph
    .split(/(?<=[.!?])\s+|(?<=[。！？；;])/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length <= 1) {
    const pieces: string[] = [];
    for (let i = 0; i < paragraph.length; i += maxChunkChars) {
      pieces.push(paragraph.slice(i, i + maxChunkChars));
    }
    return pieces;
  }

  const out: string[] = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > maxChunkChars) {
      if (current) {
        out.push(current);
        current = '';
      }
      for (let i = 0; i < sentence.length; i += maxChunkChars) {
        out.push(sentence.slice(i, i + maxChunkChars));
      }
      continue;
    }
    if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxChunkChars) {
      current = `${current} ${sentence}`;
    } else {
      out.push(current);
      current = sentence;
    }
  }
  if (current) out.push(current);
  return out;
}

export function splitDocumentIntoTranslationChunks(
  text: string,
  maxChunkChars: number = DEFAULT_TRANSLATION_CHUNK_CHARS
): string[] {
  const limit =
    Number.isFinite(maxChunkChars) && maxChunkChars >= 200
      ? Math.floor(maxChunkChars)
      : DEFAULT_TRANSLATION_CHUNK_CHARS;
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const rawParagraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let buffer = '';

  const pushParagraph = (para: string) => {
    if (para.length > limit) {
      if (buffer) {
        chunks.push(buffer);
        buffer = '';
      }
      for (const piece of splitOversizedParagraph(para, limit)) {
        chunks.push(piece);
      }
      return;
    }

    if (!buffer) {
      buffer = para;
    } else if (buffer.length + 2 + para.length <= limit) {
      buffer = `${buffer}\n\n${para}`;
    } else {
      chunks.push(buffer);
      buffer = para;
    }
  };

  for (const para of rawParagraphs) {
    pushParagraph(para);
  }
  if (buffer) {
    chunks.push(buffer);
  }
  return chunks;
}

interface RawSelectionTranslationPayload {
  translatedText?: unknown;
  translated_text?: unknown;
  sourceLang?: unknown;
  plainSummary?: unknown;
  plain_summary?: unknown;
  economicsTerms?: unknown;
  economics_terms?: unknown;
}

function normalizeEconomicsTerms(raw: unknown): EconomicsTermNote[] {
  if (!Array.isArray(raw)) return [];
  const list: EconomicsTermNote[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const term = typeof obj.term === 'string' ? obj.term.trim() : '';
    const original = typeof obj.original === 'string' ? obj.original.trim() : undefined;
    const explanation = typeof obj.explanation === 'string' ? obj.explanation.trim() : '';
    if (term && explanation) {
      list.push({ term, ...(original ? { original } : {}), explanation });
    }
  }
  return list.slice(0, 5);
}

export interface ResolveVisibleSegmentsOptions {
  scope?: 'active_range' | 'all';
  targetLang?: string;
  style?: TranslationStyle;
}

/**
 * 统一从 PaperFullTranslationCache 派生“译文”与“双语对照”视图数据源，确保双视图严格同源同步。
 */
export function resolveVisibleTranslationSegments(
  cache: PaperFullTranslationCache | null | undefined,
  options: ResolveVisibleSegmentsOptions = {}
): PaperTranslationSegment[] {
  if (!cache) return [];

  const scope = options.scope ?? 'active_range';
  const requestedLang = options.targetLang?.trim();
  const requestedStyle = options.style;
  const effectiveLang = requestedLang || cache.target_lang || 'zh-CN';
  const effectiveStyle = requestedStyle || cache.style || 'academic';

  let bucket: Record<number, PaperParagraphTranslation> | undefined;

  if (cache.paragraph_variants && Object.keys(cache.paragraph_variants).length > 0) {
    const key = getTranslationVariantKey(effectiveLang, effectiveStyle);
    bucket = cache.paragraph_variants[key];
    if (!bucket) {
      return [];
    }
  } else if (cache.paragraph_translations) {
    const cacheLang = cache.target_lang || 'zh-CN';
    const cacheStyle = cache.style || 'academic';
    if (
      (requestedLang && requestedLang !== cacheLang) ||
      (requestedStyle && requestedStyle !== cacheStyle)
    ) {
      return [];
    }
    bucket = cache.paragraph_translations;
  }

  if (bucket) {
    const entries = Object.values(bucket)
      .filter((item) => item && typeof item.paragraphIndex === 'number' && item.translated.trim())
      .sort((a, b) => a.paragraphIndex - b.paragraphIndex);

    const filtered =
      scope === 'active_range' && cache.active_range
        ? entries.filter(
            (item) =>
              item.paragraphIndex >= cache.active_range!.startParagraph &&
              item.paragraphIndex <= cache.active_range!.endParagraph
          )
        : entries;

    return filtered.map((item, idx) => ({
      index: idx,
      paragraphIndex: item.paragraphIndex,
      source: item.source,
      translated: item.translated,
      model: item.model,
    }));
  }

  // Fallback for legacy caches containing only segments[]
  const cacheLang = cache.target_lang || 'zh-CN';
  const cacheStyle = cache.style || 'academic';
  if (
    (requestedLang && requestedLang !== cacheLang) ||
    (requestedStyle && requestedStyle !== cacheStyle)
  ) {
    return [];
  }

  const legacySegments = Array.isArray(cache.segments) ? [...cache.segments] : [];
  if (scope === 'active_range' && cache.active_range) {
    return legacySegments.filter((seg) => {
      const pIdx = seg.paragraphIndex ?? seg.index + 1;
      return pIdx >= cache.active_range!.startParagraph && pIdx <= cache.active_range!.endParagraph;
    });
  }
  return legacySegments;
}

export interface AiTranslatorProviderResolver {
  (providerConfigId?: string): Promise<{ providerConfig: AiProviderConfig; apiKey: string }>;
}

export interface FullTranslationProgressEvent {
  paperId: string;
  completedSegments: number;
  totalSegments: number;
  latestSegment: PaperTranslationSegment;
}

export interface TranslatorPluginDefaults {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
}

export interface SelectionTranslationOptions {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export class AiEconomicsTranslatorPlugin implements TranslatorPlugin {
  readonly id = 'builtin.ai-economics-translator';
  readonly name = 'AI 划词翻译、经济学术语解释与全文对照插件';
  readonly description =
    '调用用户已配置的应用内 AI 模型，提供中英互译、经济学术语与直觉解读、单页快译以及支持断点续译和区间翻译的全文对照。';

  private readonly aiClient: AiClient;
  private readonly resolveProvider: AiTranslatorProviderResolver;
  private readonly defaultCache?: AiResponseCache;
  private readonly defaultGlossary?: readonly GlossaryEntry[];

  constructor(
    aiClient: AiClient,
    resolveProvider: AiTranslatorProviderResolver,
    defaults: TranslatorPluginDefaults = {}
  ) {
    this.aiClient = aiClient;
    this.resolveProvider = resolveProvider;
    this.defaultCache = defaults.cache;
    this.defaultGlossary = defaults.glossary;
  }

  async translateSelection(
    text: string,
    targetLang: string = 'zh-CN',
    providerConfigId?: string,
    style: TranslationStyle = 'academic',
    options: SelectionTranslationOptions = {}
  ): Promise<TranslationResult> {
    const cleaned = text.trim();
    if (!cleaned) {
      throw new Error('选中的文本为空，无法翻译。');
    }

    const { providerConfig, apiKey } = await this.resolveProvider(providerConfigId);
    const mergedGlossary = mergeGlossaryEntries(options.glossary ?? this.defaultGlossary);
    const snippet = cleaned.slice(0, 2400);
    const matchedGlossary = matchRelevantGlossaryEntries(snippet, mergedGlossary, 12);
    const glossaryHash = computeGlossaryHash(matchedGlossary);
    const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

    const activeCache = options.cache ?? this.defaultCache;
    const bypassCache = Boolean(options.skipCache || options.forceRefresh);
    const cacheKey = buildAiCacheKey({
      taskType: 'selection_translate',
      normalizedText: snippet,
      targetLang,
      style,
      glossaryHash,
      modelId: `${providerConfig.provider}:${providerConfig.model}`,
    });

    if (activeCache && !bypassCache) {
      const hit = activeCache.get<TranslationResult>(cacheKey);
      if (hit.hit) {
        return {
          ...hit.value,
        };
      }
    }

    const wrapped = wrapSourceTextForPrompt(snippet, {
      targetLang,
      glossaryLine,
    });
    const callParams = TASK_DEFAULT_CALL_PARAMS.selection_translate;

    const res = await this.aiClient.chat(
      providerConfig,
      apiKey,
      {
        systemPrompt: buildTaskSystemPrompt('selection_translate', { targetLang, style }),
        userPrompt: wrapped.userPrompt,
        temperature: providerConfig.temperature ?? callParams.temperature,
        maxTokens: Math.min(providerConfig.maxTokens ?? callParams.maxTokens, callParams.maxTokens),
      },
      { signal: options.signal }
    );

    const cleanedRaw = stripPromptEcho(res.text, { targetLang });
    let result: TranslationResult;

    try {
      const parsed = parseAiJsonResponse<RawSelectionTranslationPayload>(
        cleanedRaw,
        (val): val is RawSelectionTranslationPayload => {
          if (typeof val !== 'object' || val === null || Array.isArray(val)) return false;
          const obj = val as Record<string, unknown>;
          return (
            typeof obj.translatedText === 'string' ||
            typeof obj.translated_text === 'string'
          );
        }
      );
      const translatedText = stripPromptEcho(
        (typeof parsed.translatedText === 'string' && parsed.translatedText.trim()) ||
          (typeof parsed.translated_text === 'string' && parsed.translated_text.trim()) ||
          cleanedRaw,
        { targetLang }
      );
      const sourceLang =
        typeof parsed.sourceLang === 'string' && parsed.sourceLang.trim()
          ? parsed.sourceLang.trim()
          : 'auto';
      const plainSummary =
        (typeof parsed.plainSummary === 'string' && parsed.plainSummary.trim()) ||
        (typeof parsed.plain_summary === 'string' && parsed.plain_summary.trim()) ||
        undefined;
      const economicsTerms = normalizeEconomicsTerms(
        parsed.economicsTerms ?? parsed.economics_terms
      );
      result = {
        translatedText,
        sourceLang,
        targetLang,
        style,
        ...(plainSummary ? { plainSummary } : {}),
        providerName: `${providerConfig.label || providerConfig.provider} (${res.model})`,
        economicsTerms,
      };
    } catch {
      result = {
        translatedText: cleanedRaw,
        sourceLang: 'auto',
        targetLang,
        style,
        providerName: `${providerConfig.label || providerConfig.provider} (${res.model})`,
        economicsTerms: [],
      };
    }

    if (activeCache) {
      activeCache.set(cacheKey, result, {
        taskType: 'selection_translate',
        modelId: providerConfig.model,
      });
    }

    return result;
  }

  async translateSinglePage(
    paper: Pick<PaperMeta, 'paper_id' | 'title' | 'chinese_title' | 'author' | 'year'>,
    pageNumber: number,
    pageText: string,
    options: {
      targetLang?: string;
      style?: TranslationStyle;
      providerConfigId?: string;
      cache?: AiResponseCache;
      glossary?: readonly GlossaryEntry[];
      forceRefresh?: boolean;
      signal?: AbortSignal;
    } = {}
  ): Promise<PaperPageTranslationEntry> {
    const cleaned = pageText.trim();
    if (!cleaned) {
      throw new Error(`第 ${pageNumber} 页暂无可提取文本，无法翻译该页。`);
    }
    const pageQuality = assessPdfPageTextQuality(cleaned);
    if (pageQuality.quality === 'garbled') {
      throw new Error(
        `第 ${pageNumber} 页提取文本存在严重字体编码乱码（乱码率 ${Math.round(pageQuality.garbleRatio * 100)}%），已自动拦截翻译以防浪费 Token。建议直接对照上方 PDF 原页阅读。`
      );
    }
    const targetLang = options.targetLang ?? 'zh-CN';
    const style: TranslationStyle = options.style ?? 'academic';
    const { providerConfig, apiKey } = await this.resolveProvider(options.providerConfigId);

    const snippet = cleaned.slice(0, 6000);
    const mergedGlossary = mergeGlossaryEntries(options.glossary ?? this.defaultGlossary);
    const matchedGlossary = matchRelevantGlossaryEntries(snippet, mergedGlossary, 12);
    const glossaryHash = computeGlossaryHash(matchedGlossary);
    const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

    const activeCache = options.cache ?? this.defaultCache;
    const cacheKey = buildAiCacheKey({
      taskType: 'paragraph_translate',
      normalizedText: snippet,
      targetLang,
      style,
      glossaryHash,
      modelId: `${providerConfig.provider}:${providerConfig.model}`,
    });

    if (activeCache && !options.forceRefresh) {
      const hit = activeCache.get<string>(cacheKey);
      if (hit.hit) {
        return {
          pageNumber,
          source: cleaned,
          translated: hit.value,
          translated_at: new Date().toISOString(),
          provider: providerConfig.label || providerConfig.provider,
          model: providerConfig.model,
          style,
        };
      }
    }

    const wrapped = wrapSourceTextForPrompt(snippet, {
      title: paper.title,
      chineseTitle: paper.chinese_title,
      targetLang,
      segmentLabel: `第 ${pageNumber} 页`,
      glossaryLine,
    });

    const res = await this.aiClient.chat(
      providerConfig,
      apiKey,
      {
        systemPrompt: buildTaskSystemPrompt('paragraph_translate', { targetLang, style }),
        userPrompt: wrapped.userPrompt,
        temperature: providerConfig.temperature ?? 0.15,
        maxTokens: providerConfig.maxTokens ?? 3000,
      },
      { signal: options.signal }
    );

    const cleanedOutput = stripPromptEcho(res.text, {
      title: paper.title,
      chineseTitle: paper.chinese_title,
      paperId: paper.paper_id,
      targetLang,
    });

    if (activeCache && cleanedOutput.trim().length > 0) {
      activeCache.set(cacheKey, cleanedOutput, {
        taskType: 'paragraph_translate',
        modelId: res.model || providerConfig.model,
      });
    }

    return {
      pageNumber,
      source: cleaned,
      translated: cleanedOutput,
      translated_at: new Date().toISOString(),
      provider: providerConfig.label || providerConfig.provider,
      model: res.model || providerConfig.model,
      style,
    };
  }

  async translateFullDocument(
    paper: Pick<PaperMeta, 'paper_id' | 'title' | 'chinese_title' | 'author' | 'year'>,
    fullText: string,
    options: {
      targetLang?: string;
      style?: TranslationStyle;
      maxChunkChars?: number;
      providerConfigId?: string;
      existingCache?: PaperFullTranslationCache | null;
      cache?: AiResponseCache;
      glossary?: readonly GlossaryEntry[];
      forceRefresh?: boolean;
      signal?: AbortSignal;
      onSegmentDone?: (
        progress: FullTranslationProgressEvent,
        snapshot: PaperFullTranslationCache
      ) => Promise<void> | void;
    } = {}
  ): Promise<PaperFullTranslationCache> {
    const targetLang = options.targetLang ?? 'zh-CN';
    const style: TranslationStyle = options.style ?? 'academic';
    const chunks = splitDocumentIntoTranslationChunks(fullText, options.maxChunkChars);
    if (chunks.length === 0) {
      throw new Error(
        '当前文献没有可提取的正文文本（可能尚未导入原文或为纯扫描件 PDF），无法执行全文翻译。'
      );
    }
    const fullQuality = assessPdfPageTextQuality(fullText.slice(0, 8000));
    if (fullQuality.quality === 'garbled') {
      throw new Error(
        `检测到该文献提取文本存在严重编码乱码（乱码率 ${Math.round(fullQuality.garbleRatio * 100)}%），已自动拦截全文翻译以防止浪费大量 Token。`
      );
    }

    const fingerprint = computeTextFingerprint(fullText);
    const { providerConfig, apiKey } = await this.resolveProvider(options.providerConfigId);
    const mergedGlossary = mergeGlossaryEntries(options.glossary ?? this.defaultGlossary);
    const activeCache = options.cache ?? this.defaultCache;

    // Resume from existing partial cache if fingerprint, targetLang, and style match
    const canResume =
      !options.forceRefresh &&
      options.existingCache &&
      options.existingCache.source_fingerprint === fingerprint &&
      options.existingCache.target_lang === targetLang &&
      (options.existingCache.style ?? 'academic') === style &&
      options.existingCache.total_segments === chunks.length;

    const segmentsMap = new Map<number, PaperTranslationSegment>();
    if (canResume && options.existingCache) {
      for (const seg of options.existingCache.segments) {
        if (seg.translated.trim()) {
          segmentsMap.set(seg.index, seg);
        }
      }
    }

    const preservedPageTranslations = options.existingCache?.page_translations;
    const preservedVariants =
      options.existingCache?.source_fingerprint === fingerprint
        ? options.existingCache.paragraph_variants
        : undefined;
    const preservedParaTranslations =
      options.existingCache?.source_fingerprint === fingerprint
        ? options.existingCache.paragraph_translations
        : undefined;
    const preservedRanges =
      options.existingCache?.source_fingerprint === fingerprint
        ? options.existingCache.translated_ranges
        : undefined;
    const preservedActiveRange =
      options.existingCache?.source_fingerprint === fingerprint
        ? options.existingCache.active_range
        : undefined;
    let resolvedModel = providerConfig.model;

    const buildSnapshot = (): PaperFullTranslationCache => {
      const ordered = Array.from(segmentsMap.values()).sort((a, b) => a.index - b.index);
      return {
        schema_version: TRANSLATION_CACHE_SCHEMA_VERSION,
        paper_id: paper.paper_id,
        target_lang: targetLang,
        style,
        provider: providerConfig.label || providerConfig.provider,
        model: resolvedModel,
        source_fingerprint: fingerprint,
        translated_at: new Date().toISOString(),
        total_segments: chunks.length,
        completed_segments: ordered.length,
        is_complete: ordered.length >= chunks.length,
        segments: ordered,
        full_translated_text: ordered.map((s) => s.translated).join('\n\n'),
        ...(preservedActiveRange ? { active_range: preservedActiveRange } : {}),
        ...(preservedRanges ? { translated_ranges: preservedRanges } : {}),
        ...(preservedParaTranslations ? { paragraph_translations: preservedParaTranslations } : {}),
        ...(preservedVariants ? { paragraph_variants: preservedVariants } : {}),
        ...(preservedPageTranslations ? { page_translations: preservedPageTranslations } : {}),
      };
    };

    for (let idx = 0; idx < chunks.length; idx += 1) {
      if (options.signal?.aborted) {
        return buildSnapshot();
      }
      if (segmentsMap.has(idx)) {
        continue;
      }

      const chunk = chunks[idx]!;
      const matchedGlossary = matchRelevantGlossaryEntries(chunk, mergedGlossary, 12);
      const glossaryHash = computeGlossaryHash(matchedGlossary);
      const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);
      const prevTail = idx > 0 ? extractTailContextSentence(chunks[idx - 1], 120) : '';

      const cacheKey = buildAiCacheKey({
        taskType: 'paragraph_translate',
        normalizedText: chunk,
        targetLang,
        style,
        glossaryHash,
        modelId: `${providerConfig.provider}:${providerConfig.model}`,
      });

      let translatedChunk: string;
      let fromCache = false;

      if (activeCache && !options.forceRefresh) {
        const hit = activeCache.get<string>(cacheKey);
        if (hit.hit && typeof hit.value === 'string' && hit.value.trim().length > 0) {
          translatedChunk = hit.value;
          fromCache = true;
        } else {
          const wrapped = wrapSourceTextForPrompt(chunk, {
            title: paper.title,
            chineseTitle: paper.chinese_title,
            targetLang,
            segmentLabel: `第 ${idx + 1} / ${chunks.length} 段`,
            glossaryLine,
            tailContext: prevTail,
          });
          let res;
          try {
            res = await this.aiClient.chat(
              providerConfig,
              apiKey,
              {
                systemPrompt: buildTaskSystemPrompt('paragraph_translate', { targetLang, style }),
                userPrompt: wrapped.userPrompt,
                temperature: providerConfig.temperature ?? 0.15,
                maxTokens: providerConfig.maxTokens ?? 2800,
              },
              { signal: options.signal }
            );
          } catch (err) {
            if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
              return buildSnapshot();
            }
            throw err;
          }
          resolvedModel = res.model || resolvedModel;
          translatedChunk = stripPromptEcho(res.text, {
            title: paper.title,
            chineseTitle: paper.chinese_title,
            paperId: paper.paper_id,
            targetLang,
          });
          if (translatedChunk.trim().length > 0) {
            activeCache.set(cacheKey, translatedChunk, {
              taskType: 'paragraph_translate',
              modelId: resolvedModel,
            });
          }
        }
      } else {
        const wrapped = wrapSourceTextForPrompt(chunk, {
          title: paper.title,
          chineseTitle: paper.chinese_title,
          targetLang,
          segmentLabel: `第 ${idx + 1} / ${chunks.length} 段`,
          glossaryLine,
          tailContext: prevTail,
        });
        let res;
        try {
          res = await this.aiClient.chat(
            providerConfig,
            apiKey,
            {
              systemPrompt: buildTaskSystemPrompt('paragraph_translate', { targetLang, style }),
              userPrompt: wrapped.userPrompt,
              temperature: providerConfig.temperature ?? 0.15,
              maxTokens: providerConfig.maxTokens ?? 2800,
            },
            { signal: options.signal }
          );
        } catch (err) {
          if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return buildSnapshot();
          }
          throw err;
        }
        resolvedModel = res.model || resolvedModel;
        translatedChunk = stripPromptEcho(res.text, {
          title: paper.title,
          chineseTitle: paper.chinese_title,
          paperId: paper.paper_id,
          targetLang,
        });
        if (activeCache && translatedChunk.trim().length > 0) {
          activeCache.set(cacheKey, translatedChunk, {
            taskType: 'paragraph_translate',
            modelId: resolvedModel,
          });
        }
      }

      const seg: PaperTranslationSegment = {
        index: idx,
        source: chunk,
        translated: translatedChunk,
        ...(fromCache ? { fromCache: true } : {}),
        model: resolvedModel,
      };
      segmentsMap.set(idx, seg);

      const snapshot = buildSnapshot();
      if (options.onSegmentDone) {
        await options.onSegmentDone(
          {
            paperId: paper.paper_id,
            completedSegments: snapshot.completed_segments,
            totalSegments: snapshot.total_segments,
            latestSegment: seg,
          },
          snapshot
        );
      }
    }

    return buildSnapshot();
  }

  async translateDocumentRange(
    paper: Pick<PaperMeta, 'paper_id' | 'title' | 'chinese_title' | 'author' | 'year'>,
    paragraphsInput: readonly StructuredParagraph[] | string,
    options: RangeTranslationOptionsInput & {
      existingCache?: PaperFullTranslationCache | null;
      cache?: AiResponseCache;
      glossary?: readonly GlossaryEntry[];
      signal?: AbortSignal;
      onSegmentDone?: (
        progress: FullTranslationProgressEvent,
        snapshot: PaperFullTranslationCache
      ) => Promise<void> | void;
    }
  ): Promise<PaperFullTranslationCache> {
    const paragraphs: readonly StructuredParagraph[] =
      typeof paragraphsInput === 'string'
        ? segmentPlainTextToParagraphs(paragraphsInput)
        : paragraphsInput;

    if (!Array.isArray(paragraphs) || paragraphs.length === 0) {
      throw new RangeError('当前文献没有可翻译的结构化段落。');
    }

    const { startParagraph, endParagraph } = options;
    if (
      !Number.isInteger(startParagraph) ||
      !Number.isInteger(endParagraph) ||
      startParagraph < 1 ||
      endParagraph > paragraphs.length ||
      startParagraph > endParagraph
    ) {
      throw new RangeError(
        `段落区间无效：请输入 1 到 ${paragraphs.length} 之间的有效起止段号，且起始段不可大于结束段。`
      );
    }

    const targetLang = options.targetLang ?? 'zh-CN';
    const style: TranslationStyle = options.style ?? 'academic';
    const variantKey = getTranslationVariantKey(targetLang, style);
    const mergedGlossary = mergeGlossaryEntries(options.glossary ?? this.defaultGlossary);
    const activeCache = options.cache ?? this.defaultCache;
    const { providerConfig, apiKey } = await this.resolveProvider(options.providerConfigId);

    const paragraphByIndex = new Map<number, StructuredParagraph>();
    for (let i = 0; i < paragraphs.length; i += 1) {
      const p = paragraphs[i]!;
      const pIdx = typeof p.index === 'number' && p.index >= 1 ? p.index : i + 1;
      paragraphByIndex.set(pIdx, p);
    }

    const docFingerprint = computeTextFingerprint(
      paragraphs.map((p) => p.text).join('\n\n')
    );
    const cacheMatchesDoc =
      !options.existingCache?.source_fingerprint ||
      options.existingCache.source_fingerprint === docFingerprint;

    // Clone existing variant buckets cleanly only when document fingerprint matches
    const nextVariants: Record<string, Record<number, PaperParagraphTranslation>> = {};
    if (cacheMatchesDoc && options.existingCache?.paragraph_variants) {
      for (const [vKey, bucket] of Object.entries(options.existingCache.paragraph_variants)) {
        nextVariants[vKey] = { ...bucket };
      }
    }
    if (cacheMatchesDoc && options.existingCache?.paragraph_translations) {
      const legacyKey = getTranslationVariantKey(
        options.existingCache.target_lang || 'zh-CN',
        options.existingCache.style || 'academic'
      );
      if (!nextVariants[legacyKey]) {
        nextVariants[legacyKey] = { ...options.existingCache.paragraph_translations };
      }
    }

    const currentBucket: Record<number, PaperParagraphTranslation> = {
      ...(nextVariants[variantKey] ?? {}),
    };
    nextVariants[variantKey] = currentBucket;

    const existingRanges =
      cacheMatchesDoc && Array.isArray(options.existingCache?.translated_ranges)
        ? [...options.existingCache.translated_ranges]
        : [];
    const preservedPageTranslations = cacheMatchesDoc
      ? options.existingCache?.page_translations
      : undefined;

    let resolvedModel = providerConfig.model;
    const activeRange = { startParagraph, endParagraph };

    const buildRangeSnapshot = (completedEndParagraph: number | null): PaperFullTranslationCache => {
      const orderedEntries = Object.values(currentBucket)
        .filter((e) => e && e.translated.trim())
        .sort((a, b) => a.paragraphIndex - b.paragraphIndex);

      const segments: PaperTranslationSegment[] = orderedEntries.map((entry, idx) => ({
        index: idx,
        paragraphIndex: entry.paragraphIndex,
        source: entry.source,
        translated: entry.translated,
        model: entry.model,
      }));

      const activeRangeSegments = segments.filter(
        (s) =>
          (s.paragraphIndex ?? 0) >= startParagraph &&
          (s.paragraphIndex ?? 0) <= endParagraph
      );

      const nowIso = new Date().toISOString();
      const nextRanges: TranslationRangeRecord[] =
        completedEndParagraph !== null && completedEndParagraph >= startParagraph
          ? [
              ...existingRanges.filter(
                (r) =>
                  !(r.startParagraph === startParagraph && r.endParagraph === completedEndParagraph)
              ),
              { startParagraph, endParagraph: completedEndParagraph, translated_at: nowIso },
            ]
          : existingRanges;

      return {
        schema_version: TRANSLATION_CACHE_SCHEMA_VERSION,
        paper_id: paper.paper_id,
        target_lang: targetLang,
        style,
        provider: providerConfig.label || providerConfig.provider,
        model: resolvedModel,
        source_fingerprint: docFingerprint,
        translated_at: nowIso,
        total_segments: paragraphs.length,
        completed_segments: orderedEntries.length,
        is_complete: orderedEntries.length >= paragraphs.length,
        segments,
        full_translated_text: activeRangeSegments.map((s) => s.translated).join('\n\n'),
        active_range: activeRange,
        translated_ranges: nextRanges,
        paragraph_translations: { ...currentBucket },
        paragraph_variants: nextVariants,
        ...(preservedPageTranslations ? { page_translations: preservedPageTranslations } : {}),
      };
    };

    const rangeTotal = endParagraph - startParagraph + 1;
    let rangeProcessed = 0;

    // Guard against garbled text before spending any tokens on the requested range
    const rangeSampleText = Array.from({ length: Math.min(rangeTotal, 15) }, (_, offset) => {
      const p = paragraphByIndex.get(startParagraph + offset) ?? paragraphs[startParagraph + offset - 1];
      return p?.text ?? '';
    }).join('\n');
    const rangeQuality = assessPdfPageTextQuality(rangeSampleText.slice(0, 6000));
    if (rangeQuality.quality === 'garbled') {
      throw new Error(
        `检测到所选段落存在严重字体编码乱码（乱码率 ${Math.round(rangeQuality.garbleRatio * 100)}%），已自动拦截区间翻译以防止浪费 Token。`
      );
    }

    const batchMaxChars =
      typeof options.batchMaxChars === 'number' && options.batchMaxChars >= 200
        ? Math.floor(options.batchMaxChars)
        : 0;

    // Helper: parse [P12] ... [P13] ... delimited batch translation response
    const parseBatchedTranslations = (
      rawOutput: string,
      expectedIndices: readonly number[]
    ): Map<number, string> => {
      const cleaned = stripPromptEcho(rawOutput, {
        title: paper.title,
        chineseTitle: paper.chinese_title,
        paperId: paper.paper_id,
        targetLang,
      });
      const result = new Map<number, string>();
      const tagRe = /\[P(\d+)\]\s*/g;
      const matches: Array<{ idx: number; start: number; end: number }> = [];
      let m: RegExpExecArray | null;
      while ((m = tagRe.exec(cleaned)) !== null) {
        matches.push({ idx: Number.parseInt(m[1]!, 10), start: m.index, end: tagRe.lastIndex });
      }
      const expectedSet = new Set(expectedIndices);
      for (let i = 0; i < matches.length; i += 1) {
        const cur = matches[i]!;
        if (!expectedSet.has(cur.idx)) continue;
        const bodyEnd = i + 1 < matches.length ? matches[i + 1]!.start : cleaned.length;
        const body = cleaned.slice(cur.end, bodyEnd).trim();
        if (body.length > 0) {
          result.set(cur.idx, body);
        }
      }
      return result;
    };

    const emitParagraphDone = async (
      pIdx: number,
      latestSeg: PaperTranslationSegment
    ): Promise<void> => {
      rangeProcessed += 1;
      const snapshot = buildRangeSnapshot(pIdx);
      if (options.onSegmentDone) {
        await options.onSegmentDone(
          {
            paperId: paper.paper_id,
            completedSegments: rangeProcessed,
            totalSegments: rangeTotal,
            latestSegment: latestSeg,
          },
          snapshot
        );
      }
    };

    const translateSingleParagraph = async (pIdx: number): Promise<PaperTranslationSegment> => {
      const para = paragraphByIndex.get(pIdx) ?? paragraphs[pIdx - 1]!;
      const paraText = para.text.trim();
      const paraFingerprint = computeTextFingerprint(paraText);
      const matchedGlossary = matchRelevantGlossaryEntries(paraText, mergedGlossary, 12);
      const glossaryHash = computeGlossaryHash(matchedGlossary);
      const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);
      const cacheKey = buildAiCacheKey({
        taskType: 'paragraph_translate',
        normalizedText: paraText,
        targetLang,
        style,
        glossaryHash,
        modelId: `${providerConfig.provider}:${providerConfig.model}`,
      });

      const prevPara =
        pIdx > 1 ? (paragraphByIndex.get(pIdx - 1) ?? paragraphs[pIdx - 2]) : undefined;
      const tailContext = extractTailContextSentence(prevPara?.text, 120);
      const wrapped = wrapSourceTextForPrompt(paraText, {
        title: paper.title,
        chineseTitle: paper.chinese_title,
        targetLang,
        segmentLabel: `第 ${pIdx} / ${paragraphs.length} 段`,
        glossaryLine,
        tailContext,
      });
      const callParams = TASK_DEFAULT_CALL_PARAMS.paragraph_translate;
      const res = await this.aiClient.chat(
        providerConfig,
        apiKey,
        {
          systemPrompt: buildTaskSystemPrompt('paragraph_translate', { targetLang, style }),
          userPrompt: wrapped.userPrompt,
          temperature: providerConfig.temperature ?? callParams.temperature,
          maxTokens: providerConfig.maxTokens ?? callParams.maxTokens,
        },
        { signal: options.signal }
      );
      resolvedModel = res.model || resolvedModel;
      const translatedText = stripPromptEcho(res.text, {
        title: paper.title,
        chineseTitle: paper.chinese_title,
        paperId: paper.paper_id,
        targetLang,
      });
      if (activeCache && translatedText.trim().length > 0) {
        activeCache.set(cacheKey, translatedText, {
          taskType: 'paragraph_translate',
          modelId: resolvedModel,
        });
      }
      currentBucket[pIdx] = {
        paragraphIndex: pIdx,
        source: paraText,
        translated: translatedText,
        translated_at: new Date().toISOString(),
        style,
        target_lang: targetLang,
        model: resolvedModel,
        source_fingerprint: paraFingerprint,
      };
      return {
        index: pIdx - startParagraph,
        paragraphIndex: pIdx,
        source: paraText,
        translated: translatedText,
        model: resolvedModel,
      };
    };

    let pIdx = startParagraph;
    while (pIdx <= endParagraph) {
      if (options.signal?.aborted) {
        return buildRangeSnapshot(rangeProcessed > 0 ? startParagraph + rangeProcessed - 1 : null);
      }

      const para = paragraphByIndex.get(pIdx) ?? paragraphs[pIdx - 1]!;
      const paraText = para.text.trim();
      const paraFingerprint = computeTextFingerprint(paraText);
      const existingPara = currentBucket[pIdx];

      const matchesExistingVariant =
        !options.forceRefresh &&
        existingPara &&
        existingPara.translated.trim().length > 0 &&
        (existingPara.source_fingerprint
          ? existingPara.source_fingerprint === paraFingerprint
          : computeTextFingerprint(existingPara.source) === paraFingerprint);

      if (matchesExistingVariant) {
        await emitParagraphDone(pIdx, {
          index: pIdx - startParagraph,
          paragraphIndex: pIdx,
          source: paraText,
          translated: existingPara.translated,
          fromCache: true,
          model: existingPara.model,
        });
        pIdx += 1;
        continue;
      }

      const matchedGlossary = matchRelevantGlossaryEntries(paraText, mergedGlossary, 12);
      const glossaryHash = computeGlossaryHash(matchedGlossary);
      const cacheKey = buildAiCacheKey({
        taskType: 'paragraph_translate',
        normalizedText: paraText,
        targetLang,
        style,
        glossaryHash,
        modelId: `${providerConfig.provider}:${providerConfig.model}`,
      });

      if (activeCache && !options.forceRefresh) {
        const hit = activeCache.get<string>(cacheKey);
        if (hit.hit && typeof hit.value === 'string' && hit.value.trim().length > 0) {
          currentBucket[pIdx] = {
            paragraphIndex: pIdx,
            source: paraText,
            translated: hit.value,
            translated_at: new Date().toISOString(),
            style,
            target_lang: targetLang,
            model: resolvedModel,
            source_fingerprint: paraFingerprint,
          };
          await emitParagraphDone(pIdx, {
            index: pIdx - startParagraph,
            paragraphIndex: pIdx,
            source: paraText,
            translated: hit.value,
            fromCache: true,
            model: resolvedModel,
          });
          pIdx += 1;
          continue;
        }
      }

      // Optional batch packing: pack consecutive uncached short paragraphs into one API call
      if (batchMaxChars > 0) {
        const batchIndices: number[] = [];
        let batchChars = 0;
        let scanIdx = pIdx;
        while (scanIdx <= endParagraph) {
          const cand = paragraphByIndex.get(scanIdx) ?? paragraphs[scanIdx - 1]!;
          const candText = cand.text.trim();
          const candFp = computeTextFingerprint(candText);
          const candExisting = currentBucket[scanIdx];
          const candCachedInBucket =
            !options.forceRefresh &&
            candExisting &&
            candExisting.translated.trim().length > 0 &&
            (candExisting.source_fingerprint
              ? candExisting.source_fingerprint === candFp
              : computeTextFingerprint(candExisting.source) === candFp);
          if (candCachedInBucket) break;

          if (activeCache && !options.forceRefresh) {
            const candGlossary = matchRelevantGlossaryEntries(candText, mergedGlossary, 12);
            const candKey = buildAiCacheKey({
              taskType: 'paragraph_translate',
              normalizedText: candText,
              targetLang,
              style,
              glossaryHash: computeGlossaryHash(candGlossary),
              modelId: `${providerConfig.provider}:${providerConfig.model}`,
            });
            const candHit = activeCache.get<string>(candKey);
            if (candHit.hit && typeof candHit.value === 'string' && candHit.value.trim().length > 0) {
              break;
            }
          }

          if (batchIndices.length > 0 && batchChars + candText.length > batchMaxChars) {
            break;
          }
          batchIndices.push(scanIdx);
          batchChars += candText.length + 12;
          scanIdx += 1;
          if (batchIndices.length >= 10) break;
        }

        if (batchIndices.length >= 2) {
          const combinedSource = batchIndices
            .map((bi) => {
              const bPara = paragraphByIndex.get(bi) ?? paragraphs[bi - 1]!;
              return `[P${bi}]\n${bPara.text.trim()}`;
            })
            .join('\n\n');
          const batchGlossary = matchRelevantGlossaryEntries(combinedSource, mergedGlossary, 12);
          const batchGlossaryLine = formatGlossaryPromptBlock(batchGlossary);
          const prevPara =
            pIdx > 1 ? (paragraphByIndex.get(pIdx - 1) ?? paragraphs[pIdx - 2]) : undefined;
          const tailContext = extractTailContextSentence(prevPara?.text, 120);
          const wrapped = wrapSourceTextForPrompt(combinedSource, {
            title: paper.title,
            chineseTitle: paper.chinese_title,
            targetLang,
            segmentLabel: `第 ${batchIndices[0]}–${batchIndices[batchIndices.length - 1]} / ${paragraphs.length} 段（批量合包，请严格保留每段开头的 [P段号] 标记逐段对应输出）`,
            glossaryLine: batchGlossaryLine,
            tailContext,
          });
          const callParams = TASK_DEFAULT_CALL_PARAMS.paragraph_translate;
          let batchRes;
          try {
            batchRes = await this.aiClient.chat(
              providerConfig,
              apiKey,
              {
                systemPrompt: buildTaskSystemPrompt('paragraph_translate', { targetLang, style }),
                userPrompt: wrapped.userPrompt,
                temperature: providerConfig.temperature ?? callParams.temperature,
                maxTokens: providerConfig.maxTokens ?? Math.max(callParams.maxTokens, 3200),
              },
              { signal: options.signal }
            );
          } catch (err) {
            if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
              return buildRangeSnapshot(
                rangeProcessed > 0 ? startParagraph + rangeProcessed - 1 : null
              );
            }
            throw err;
          }
          resolvedModel = batchRes.model || resolvedModel;
          const parsedMap = parseBatchedTranslations(batchRes.text, batchIndices);

          for (const bi of batchIndices) {
            if (options.signal?.aborted) {
              return buildRangeSnapshot(
                rangeProcessed > 0 ? startParagraph + rangeProcessed - 1 : null
              );
            }
            const parsedText = parsedMap.get(bi);
            if (parsedText) {
              const bPara = paragraphByIndex.get(bi) ?? paragraphs[bi - 1]!;
              const bText = bPara.text.trim();
              const bFp = computeTextFingerprint(bText);
              const bGlossary = matchRelevantGlossaryEntries(bText, mergedGlossary, 12);
              const bKey = buildAiCacheKey({
                taskType: 'paragraph_translate',
                normalizedText: bText,
                targetLang,
                style,
                glossaryHash: computeGlossaryHash(bGlossary),
                modelId: `${providerConfig.provider}:${providerConfig.model}`,
              });
              if (activeCache) {
                activeCache.set(bKey, parsedText, {
                  taskType: 'paragraph_translate',
                  modelId: resolvedModel,
                });
              }
              currentBucket[bi] = {
                paragraphIndex: bi,
                source: bText,
                translated: parsedText,
                translated_at: new Date().toISOString(),
                style,
                target_lang: targetLang,
                model: resolvedModel,
                source_fingerprint: bFp,
              };
              await emitParagraphDone(bi, {
                index: bi - startParagraph,
                paragraphIndex: bi,
                source: bText,
                translated: parsedText,
                model: resolvedModel,
              });
            } else {
              // Graceful fallback for any paragraph missing a [P#] marker
              try {
                const seg = await translateSingleParagraph(bi);
                await emitParagraphDone(bi, seg);
              } catch (err) {
                if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
                  return buildRangeSnapshot(
                    rangeProcessed > 0 ? startParagraph + rangeProcessed - 1 : null
                  );
                }
                throw err;
              }
            }
          }

          pIdx = batchIndices[batchIndices.length - 1]! + 1;
          continue;
        }
      }

      try {
        const latestSeg = await translateSingleParagraph(pIdx);
        await emitParagraphDone(pIdx, latestSeg);
      } catch (err) {
        if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return buildRangeSnapshot(
            rangeProcessed > 0 ? startParagraph + rangeProcessed - 1 : null
          );
        }
        throw err;
      }
      pIdx += 1;
    }

    return buildRangeSnapshot(endParagraph);
  }
}
