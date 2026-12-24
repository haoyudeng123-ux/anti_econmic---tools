import type {
  AiProviderConfig,
  CoreNoteFieldKey,
  GlossaryEntry,
  KnowledgeCluster,
  KnowledgeClustersSnapshot,
} from '../types/index.js';
import { AiResponseCache, buildAiCacheKey } from './cache.js';
import { AiClient, parseAiJsonResponse, type AiCallOptions } from './client.js';
import {
  computeGlossaryHash,
  formatGlossaryPromptBlock,
  matchRelevantGlossaryEntries,
  mergeGlossaryEntries,
} from './glossary.js';
import { stripPromptEcho, validateJsonStructure } from './output-guard.js';
import { buildTaskSystemPrompt, TASK_DEFAULT_CALL_PARAMS } from './prompts.js';

export interface KnowledgeClusterPaperInput {
  paper_id: string;
  title: string;
  chinese_title?: string;
  author: string;
  year: number;
  tags: string[];
  notes_user: Partial<Record<CoreNoteFieldKey | 'other_text', string>>;
  ai_ref_summary?: string;
}

export interface KnowledgeClustersExecutionOptions extends AiCallOptions {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
}

export function buildKnowledgeClustersPrompt(
  papers: readonly KnowledgeClusterPaperInput[],
  glossary?: readonly GlossaryEntry[]
): { systemPrompt: string; userPrompt: string; matchedGlossary: GlossaryEntry[] } {
  if (papers.length === 0) {
    throw new Error('生成知识主题簇至少需要 1 篇论文');
  }

  const systemPrompt = buildTaskSystemPrompt('knowledge_clusters');

  const payload = papers.map((p) => ({
    paper_id: p.paper_id,
    title: p.title,
    chinese_title: p.chinese_title ?? '',
    author: p.author,
    year: p.year,
    tags: p.tags,
    notes_user: p.notes_user,
    ...(p.ai_ref_summary ? { ai_ref_summary: p.ai_ref_summary } : {}),
  }));

  const payloadJson = JSON.stringify(payload, null, 2);
  const mergedGlossary = mergeGlossaryEntries(glossary);
  const matchedGlossary = matchRelevantGlossaryEntries(payloadJson, mergedGlossary, 12);
  const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

  const parts = [`<meta>\npaper_count: ${papers.length}\n</meta>`];
  if (glossaryLine) {
    parts.push(glossaryLine);
  }
  parts.push(
    `<source_text>\n共有 ${papers.length} 篇论文待聚类对比：\n${payloadJson}\n</source_text>`
  );
  parts.push('请严格输出合法 JSON 对象，只引用输入中存在的 paper_id。');

  return { systemPrompt, userPrompt: parts.join('\n\n'), matchedGlossary };
}

export function parseKnowledgeClustersResponse(
  rawText: string,
  meta: {
    model_label: string;
    validPaperIds?: ReadonlySet<string>;
    generated_at?: string;
  }
): KnowledgeClustersSnapshot {
  const cleaned = stripPromptEcho(rawText);
  const validation = validateJsonStructure<Record<string, unknown>>(cleaned, ['clusters']);
  const parsed = validation.ok
    ? validation.data
    : parseAiJsonResponse<Record<string, unknown>>(
        cleaned,
        (val): val is Record<string, unknown> =>
          typeof val === 'object' && val !== null && !Array.isArray(val)
      );

  const rawClusters = Array.isArray(parsed.clusters) ? parsed.clusters : null;
  if (!rawClusters || rawClusters.length === 0) {
    throw new Error('知识主题簇 JSON 缺少非空 clusters 数组');
  }

  const clusters: KnowledgeCluster[] = rawClusters.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`第 ${idx + 1} 个主题簇格式无效`);
    }
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const subfield =
      typeof obj.methodology_or_subfield === 'string'
        ? obj.methodology_or_subfield.trim()
        : '';
    const synthesis = typeof obj.synthesis === 'string' ? obj.synthesis.trim() : '';
    const clusterId =
      typeof obj.cluster_id === 'string' && obj.cluster_id.trim()
        ? obj.cluster_id.trim()
        : `cluster_${idx + 1}`;

    const rawPaperIds = Array.isArray(obj.paper_ids)
      ? obj.paper_ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const paperIds = meta.validPaperIds
      ? rawPaperIds.filter((id) => meta.validPaperIds!.has(id))
      : rawPaperIds;

    const commonalities = Array.isArray(obj.commonalities)
      ? obj.commonalities.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];
    const divergences = Array.isArray(obj.divergences)
      ? obj.divergences.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [];

    if (!name || !synthesis) {
      throw new Error(`主题簇 "${clusterId}" 缺少 name 或 synthesis`);
    }

    return {
      cluster_id: clusterId,
      name,
      methodology_or_subfield: subfield || name,
      paper_ids: Array.from(new Set(paperIds)),
      commonalities,
      divergences,
      synthesis,
    };
  });

  return {
    generated_at: meta.generated_at ?? new Date().toISOString(),
    model_label: meta.model_label,
    clusters,
  };
}

export async function generateKnowledgeClusters(
  client: AiClient,
  config: AiProviderConfig,
  apiKey: string,
  papers: readonly KnowledgeClusterPaperInput[],
  options?: KnowledgeClustersExecutionOptions
): Promise<KnowledgeClustersSnapshot> {
  const prompt = buildKnowledgeClustersPrompt(papers, options?.glossary);
  const glossaryHash = computeGlossaryHash(prompt.matchedGlossary);
  const cacheKey = buildAiCacheKey({
    taskType: 'knowledge_clusters',
    normalizedText: prompt.userPrompt,
    glossaryHash,
    modelId: `${config.provider}:${config.model}`,
  });

  const bypassCache = Boolean(options?.skipCache || options?.forceRefresh);
  if (options?.cache && !bypassCache) {
    const hit = options.cache.get<KnowledgeClustersSnapshot>(cacheKey);
    if (hit.hit) {
      return hit.value;
    }
  }

  const callParams = TASK_DEFAULT_CALL_PARAMS.knowledge_clusters;
  const modelLabel = `${config.label || config.provider} (${config.model})`;
  const validPaperIds = new Set(papers.map((p) => p.paper_id));

  const response = await client.chat(
    config,
    apiKey,
    {
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      temperature: config.temperature ?? callParams.temperature,
      maxTokens: config.maxTokens ?? callParams.maxTokens,
    },
    options
  );

  let result: KnowledgeClustersSnapshot;
  try {
    result = parseKnowledgeClustersResponse(response.text, {
      model_label: modelLabel,
      validPaperIds,
    });
  } catch (firstErr) {
    const errMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    const retryResponse = await client.chat(
      config,
      apiKey,
      {
        systemPrompt: prompt.systemPrompt,
        userPrompt: `${prompt.userPrompt}\n\n[格式纠偏] 上一次返回未通过 JSON 校验（${errMsg}）。请仅输出严格合法的单个 JSON 对象，不要包含代码围栏或额外说明。`,
        temperature: 0.1,
        maxTokens: config.maxTokens ?? callParams.maxTokens,
      },
      options
    );
    result = parseKnowledgeClustersResponse(retryResponse.text, {
      model_label: modelLabel,
      validPaperIds,
    });
  }

  if (options?.cache) {
    options.cache.set(cacheKey, result, {
      taskType: 'knowledge_clusters',
      modelId: config.model,
    });
  }

  return result;
}
