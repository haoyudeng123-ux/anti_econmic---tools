import { AiClient } from '../ai/client.js';
import { stripPromptEcho } from '../ai/output-guard.js';
import { buildTaskSystemPrompt, TASK_DEFAULT_CALL_PARAMS } from '../ai/prompts.js';
import type {
  AiProviderConfig,
  DocumentVisionParseMode,
  PaperMeta,
  PaperVisionCacheFile,
  PaperVisionPageCacheEntry,
  VisionCropRegion,
  VisionElementKind,
} from '../types/index.js';

export function createEmptyPaperVisionCache(
  paperId: string,
  nowIso: string = new Date().toISOString()
): PaperVisionCacheFile {
  return {
    schema_version: '1.0.0',
    paper_id: paperId,
    pages: {},
    updated_at: nowIso,
  };
}

/**
 * 计算两个 16 位十六进制 64-bit dHash 感知指纹的相似度（[0..1]）。
 * 用于检测经济学 PPT 渐进复用页（例如第 12-17 页共用同一 2×2 博弈矩阵逐步加圈）。
 */
export function computePerceptualHashSimilarity(hashA: string, hashB: string): number {
  const a = hashA.trim().toLowerCase();
  const b = hashB.trim().toLowerCase();
  if (!a || !b || a.length !== b.length) return 0;
  let sameBits = 0;
  const totalBits = a.length * 4;
  for (let i = 0; i < a.length; i += 1) {
    const va = Number.parseInt(a[i]!, 16);
    const vb = Number.parseInt(b[i]!, 16);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0;
    let xor = va ^ vb;
    let diff = 0;
    while (xor > 0) {
      diff += xor & 1;
      xor >>= 1;
    }
    sameBits += 4 - diff;
  }
  return Math.round((sameBits / totalBits) * 1000) / 1000;
}

export function inferVisionDetectedElements(markdown: string): VisionElementKind[] {
  const kinds = new Set<VisionElementKind>();
  if (/\|.+\|\n\|[\s:-]+\|/m.test(markdown)) {
    kinds.add('table');
  }
  if (/纳什均衡|最佳应对|占优策略|收益矩阵|蓝圈|红圈|帕累托/i.test(markdown)) {
    kinds.add('game_matrix');
  }
  if (/横轴|纵轴|坐标|曲线|交点|斜率|\bMR\b|\bMC\b|\bBR_?1\b/i.test(markdown)) {
    kinds.add('chart');
  }
  if (/\$\$[\s\S]+?\$\$|\$[^$\n]+\$/.test(markdown)) {
    kinds.add('formula');
  }
  if (/流程图|嵌套|箭头|→|⟹|层级/.test(markdown)) {
    kinds.add('flowchart');
  }
  return Array.from(kinds);
}

export class AiDocumentVisionPlugin {
  readonly id = 'anti_economic_document_vision';
  readonly name = '文献图像/表格/公式按需视觉解析插件';

  constructor(
    private readonly aiClient: AiClient,
    private readonly resolveProvider: (
      providerConfigId?: string
    ) => Promise<{ providerConfig: AiProviderConfig; apiKey: string }>
  ) {}

  async parsePageImage(
    paper: Pick<PaperMeta, 'paper_id' | 'title' | 'chinese_title' | 'author' | 'year'>,
    input: {
      pageNumber: number;
      mode: DocumentVisionParseMode;
      imageBase64: string;
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
      imageHash: string;
      region?: VisionCropRegion;
      providerConfigId?: string;
      forceRefresh?: boolean;
      existingCache?: PaperVisionCacheFile | null;
      signal?: AbortSignal;
    }
  ): Promise<{ entry: PaperVisionPageCacheEntry; cache: PaperVisionCacheFile }> {
    const nowIso = new Date().toISOString();
    const baseCache: PaperVisionCacheFile = input.existingCache
      ? {
          schema_version: '1.0.0',
          paper_id: paper.paper_id,
          pages: { ...input.existingCache.pages },
          updated_at: nowIso,
        }
      : createEmptyPaperVisionCache(paper.paper_id, nowIso);

    const existingPageEntries = [...(baseCache.pages[input.pageNumber] ?? [])];

    // 1. Exact imageHash hit on the same page -> 0 API calls
    if (!input.forceRefresh) {
      const exact = existingPageEntries.find(
        (e) => e.mode === input.mode && e.imageHash === input.imageHash
      );
      if (exact) {
        return { entry: exact, cache: baseCache };
      }
    }

    // 2. Progressive slide deduplication against adjacent previous page (full_page only)
    let prevFullEntry: PaperVisionPageCacheEntry | undefined;
    let prevSimilarity = 0;
    if (input.mode === 'full_page' && input.pageNumber > 1 && input.imageHash) {
      const prevList = baseCache.pages[input.pageNumber - 1] ?? [];
      prevFullEntry = prevList.find((e) => e.mode === 'full_page' && e.imageHash);
      if (prevFullEntry) {
        prevSimilarity = computePerceptualHashSimilarity(input.imageHash, prevFullEntry.imageHash);
      }
    }

    if (!input.forceRefresh && prevFullEntry && prevSimilarity >= 0.96) {
      const reused: PaperVisionPageCacheEntry = {
        ...prevFullEntry,
        id: `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        pageNumber: input.pageNumber,
        imageHash: input.imageHash,
        parsedAt: nowIso,
        reusedFromPage: prevFullEntry.pageNumber,
      };
      baseCache.pages[input.pageNumber] = [
        reused,
        ...existingPageEntries.filter((e) => e.imageHash !== input.imageHash),
      ];
      return { entry: reused, cache: baseCache };
    }

    const { providerConfig, apiKey } = await this.resolveProvider(input.providerConfigId);

    const promptLines = [
      `文献：${paper.chinese_title || paper.title} (${paper.author}, ${paper.year})`,
      input.mode === 'region_crop'
        ? `当前任务：精确识别第 ${input.pageNumber} 页中用户框选的局部区域（可能包含博弈矩阵、数据表、经济学坐标曲线、嵌套框图或数学公式）。`
        : `当前任务：精确识别第 ${input.pageNumber} 页完整画面，还原正文、表格、视觉圈注、坐标曲线与数学公式。`,
    ];

    // If progressive slide (85%~96% similar), pass compact anchor of previous page to save output reasoning
    if (prevFullEntry && prevSimilarity >= 0.85) {
      promptLines.push(
        `[渐进复用页提示] 本页与第 ${prevFullEntry.pageNumber} 页高度相似（相似度 ${Math.round(prevSimilarity * 100)}%），请重点核对并显式标出本页相对前一页新增的文字、红/蓝圈选、高亮色块或曲线交点。`
      );
      promptLines.push(`前页精简参考：\n${prevFullEntry.markdown.slice(0, 600)}`);
    }

    const callParams = TASK_DEFAULT_CALL_PARAMS.page_vision_parse;
    const res = await this.aiClient.chat(
      providerConfig,
      apiKey,
      {
        systemPrompt: buildTaskSystemPrompt('page_vision_parse'),
        userPrompt: promptLines.join('\n\n'),
        images: [{ mimeType: input.mimeType, base64: input.imageBase64 }],
        temperature: providerConfig.temperature ?? callParams.temperature,
        maxTokens: providerConfig.maxTokens ?? callParams.maxTokens,
      },
      { signal: input.signal }
    );

    const cleanedMarkdown = stripPromptEcho(res.text, {
      title: paper.title,
      chineseTitle: paper.chinese_title,
      paperId: paper.paper_id,
    });

    const detected = inferVisionDetectedElements(cleanedMarkdown);
    const entry: PaperVisionPageCacheEntry = {
      id: `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      pageNumber: input.pageNumber,
      mode: input.mode,
      ...(input.region ? { region: input.region } : {}),
      imageHash: input.imageHash,
      markdown: cleanedMarkdown,
      detectedElements: detected,
      provider: providerConfig.label || providerConfig.provider,
      model: res.model || providerConfig.model,
      parsedAt: nowIso,
    };

    const nextEntries =
      input.mode === 'full_page'
        ? [entry, ...existingPageEntries.filter((e) => e.mode !== 'full_page')]
        : [entry, ...existingPageEntries.filter((e) => e.imageHash !== input.imageHash)].slice(0, 8);
    baseCache.pages[input.pageNumber] = nextEntries;
    baseCache.updated_at = nowIso;

    return { entry, cache: baseCache };
  }
}
