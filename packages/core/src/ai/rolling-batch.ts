import type {
  AiProviderConfig,
  GlossaryEntry,
  PaperSourceCatalog,
  RollingBatchPaperInput,
  RollingBatchReport,
  RollingCarryOverSummary,
  RollingRecommendationItem,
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

export interface RollingBatchCandidateBase {
  paper_id: string;
  is_read: boolean;
  first_completed_at: string | null;
}

export interface RollingBatchSelection<T extends RollingBatchCandidateBase> {
  nextBatchIndex: number;
  prevReport: RollingBatchReport | null;
  allArchivedIds: string[];
  pendingOrdered: T[];
  readyBatch6: T[] | null;
}

export interface RollingBatchExecutionOptions extends AiCallOptions {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
}

export function collectArchivedPaperIds(reports: readonly RollingBatchReport[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const sorted = [...reports].sort((a, b) => a.batch_index - b.batch_index);
  for (const r of sorted) {
    for (const id of r.carry_over_summary?.all_included_paper_ids ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
    for (const id of r.included_paper_ids ?? []) {
      if (!seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
  }
  return ordered;
}

export function selectEligibleRollingBatchPapers<T extends RollingBatchCandidateBase>(
  papers: readonly T[],
  existingReports: readonly RollingBatchReport[]
): RollingBatchSelection<T> {
  const sortedReports = [...existingReports].sort((a, b) => a.batch_index - b.batch_index);
  const prevReport = sortedReports.length > 0 ? sortedReports[sortedReports.length - 1] : null;
  const allArchivedIds = collectArchivedPaperIds(sortedReports);
  const archivedSet = new Set(allArchivedIds);

  const pendingOrdered = papers
    .filter((p) => p.is_read === true && p.first_completed_at !== null && !archivedSet.has(p.paper_id))
    .sort((a, b) => {
      const ta = Date.parse(a.first_completed_at ?? '');
      const tb = Date.parse(b.first_completed_at ?? '');
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
        return ta - tb;
      }
      const isoCmp = (a.first_completed_at ?? '').localeCompare(b.first_completed_at ?? '');
      return isoCmp !== 0 ? isoCmp : a.paper_id.localeCompare(b.paper_id);
    });

  const nextBatchIndex = prevReport ? prevReport.batch_index + 1 : 1;
  const readyBatch6 = pendingOrdered.length >= 6 ? pendingOrdered.slice(0, 6) : null;

  return {
    nextBatchIndex,
    prevReport,
    allArchivedIds,
    pendingOrdered,
    readyBatch6,
  };
}

function assertValidRollingInputs(
  prevReport: RollingBatchReport | null,
  batch6Papers: readonly RollingBatchPaperInput[]
): void {
  if (batch6Papers.length !== 6) {
    throw new Error(
      `Rolling 6 篇批次分析严格要求恰好 6 篇已读论文，当前收到 ${batch6Papers.length} 篇`
    );
  }

  const batchIdSet = new Set<string>();
  for (const p of batch6Papers) {
    if (!p.paper_id || p.paper_id.trim().length === 0) {
      throw new Error('Rolling 批次中存在缺少 paper_id 的论文记录');
    }
    if (batchIdSet.has(p.paper_id)) {
      throw new Error(`Rolling 批次内部存在重复 paper_id: ${p.paper_id}`);
    }
    batchIdSet.add(p.paper_id);
  }

  if (prevReport !== null) {
    const historicalIds = new Set<string>([
      ...(prevReport.carry_over_summary?.all_included_paper_ids ?? []),
      ...(prevReport.included_paper_ids ?? []),
    ]);
    for (const p of batch6Papers) {
      if (historicalIds.has(p.paper_id)) {
        throw new Error(
          `Rolling 增量防重校验失败：论文 ${p.paper_id} 已归档于历史批次中，严禁重复纳入第 ${prevReport.batch_index + 1} 期分析`
        );
      }
    }
  }
}

function formatOfficialSourcesDigest(officialSources: PaperSourceCatalog): string {
  const intl = officialSources.international_free.map(
    (s) => `- [国际免费] ${s.name} | URL: ${s.url} | 特点: ${s.highlights}`
  );
  const zh = officialSources.chinese_official.map(
    (s) => `- [中文官方] ${s.name} | URL: ${s.url} | 特点: ${s.highlights}`
  );
  return [...intl, ...zh].join('\n');
}

export function buildRollingPrompt(params: {
  prevReport: RollingBatchReport | null;
  batch6Papers: RollingBatchPaperInput[];
  officialSources: PaperSourceCatalog;
  glossary?: readonly GlossaryEntry[];
}): { systemPrompt: string; userPrompt: string; matchedGlossary: GlossaryEntry[] } {
  const { prevReport, batch6Papers, officialSources } = params;
  assertValidRollingInputs(prevReport, batch6Papers);

  const nextBatchIndex = prevReport ? prevReport.batch_index + 1 : 1;
  const rangeStart = (nextBatchIndex - 1) * 6 + 1;
  const rangeEnd = nextBatchIndex * 6;
  const isIncremental = prevReport !== null;

  const systemPrompt = buildTaskSystemPrompt('rolling_batch', {
    nextBatchIndex,
    rangeStart,
    rangeEnd,
    isIncremental,
  });

  const currentBatchPayload = batch6Papers.map((p, idx) => ({
    order_in_batch: rangeStart + idx,
    paper_id: p.paper_id,
    title: p.title,
    author: p.author,
    year: p.year,
    tags: p.tags,
    total_minutes: p.total_minutes,
    notes_user: p.notes_user,
    ...(p.ai_ref_summary ? { ai_ref_summary: p.ai_ref_summary } : {}),
  }));

  const currentBatchJson = JSON.stringify(currentBatchPayload, null, 2);
  const mergedGlossary = mergeGlossaryEntries(params.glossary);
  const matchedGlossary = matchRelevantGlossaryEntries(currentBatchJson, mergedGlossary, 12);
  const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

  const sections: string[] = [
    `<meta>\nbatch_index: ${nextBatchIndex}\npaper_range: ${rangeStart}-${rangeEnd}\nincremental: ${String(isIncremental)}\n</meta>`,
  ];

  if (glossaryLine) {
    sections.push(glossaryLine);
  }

  const sourceParts: string[] = [];

  if (prevReport !== null) {
    // Strictly inject ONLY compact carry_over_summary (never raw notes/texts of papers 1..6(n-1))
    const compactPrevSummary = {
      batch_index: prevReport.carry_over_summary.batch_index,
      cumulative_read_count: prevReport.carry_over_summary.cumulative_read_count,
      topic_counts: prevReport.carry_over_summary.topic_counts,
      methodology_profile: prevReport.carry_over_summary.methodology_profile,
      unresolved_questions_focus: prevReport.carry_over_summary.unresolved_questions_focus,
      recommended_titles_history: prevReport.carry_over_summary.recommended_titles_history,
      paper_one_line_fingerprints: prevReport.carry_over_summary.paper_one_line_fingerprints,
      evolution_narrative: prevReport.carry_over_summary.evolution_narrative,
    };

    sourceParts.push(
      `=== 上一期（第 ${prevReport.batch_index} 期）紧凑演进摘要 (carry_over_summary) ===`,
      JSON.stringify(compactPrevSummary, null, 2),
      ''
    );
  }

  sourceParts.push(
    `=== 本期新完成 6 篇论文（第 ${rangeStart}-${rangeEnd} 篇）笔记与反馈 ===`,
    currentBatchJson,
    '',
    '=== 官方文献检索网站清单（推荐直达链接参考） ===',
    formatOfficialSourcesDigest(officialSources)
  );

  sections.push(`<source_text>\n${sourceParts.join('\n')}\n</source_text>`);
  sections.push(
    isIncremental
      ? '请严格输出 JSON，并在 markdown_report 中显式对比第 ' +
          prevReport.batch_index +
          ' 期与第 ' +
          nextBatchIndex +
          ' 期的“兴趣变化与思维进步”。'
      : '请严格输出 JSON。'
  );

  return {
    systemPrompt,
    userPrompt: sections.join('\n\n'),
    matchedGlossary,
  };
}

function isValidHttpUrl(url: string | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveRecommendationSource(
  rawItem: Record<string, unknown>,
  officialSources: PaperSourceCatalog
): RollingRecommendationItem {
  const title = typeof rawItem.title === 'string' ? rawItem.title.trim() : '';
  const reason = typeof rawItem.reason === 'string' ? rawItem.reason.trim() : '';
  const suggestedNameRaw =
    typeof rawItem.suggested_source_name === 'string'
      ? rawItem.suggested_source_name.trim()
      : '';
  const searchUrlRaw =
    typeof rawItem.search_url === 'string' ? rawItem.search_url.trim() : '';

  const allSources = [
    ...officialSources.international_free.map((s) => ({ name: s.name, url: s.url })),
    ...officialSources.chinese_official.map((s) => ({ name: s.name, url: s.url })),
  ];

  let matchedName = suggestedNameRaw;
  let matchedUrl = isValidHttpUrl(searchUrlRaw) ? searchUrlRaw : '';

  if (!matchedUrl || !matchedName) {
    const byName = allSources.find(
      (s) =>
        suggestedNameRaw &&
        (s.name.toLowerCase().includes(suggestedNameRaw.toLowerCase()) ||
          suggestedNameRaw.toLowerCase().includes(s.name.toLowerCase()))
    );
    const hasChineseTitle = /[\u4e00-\u9fff]/.test(title);
    const fallbackSource =
      byName ??
      (hasChineseTitle ? officialSources.chinese_official[0] : officialSources.international_free[0]);
    if (fallbackSource) {
      matchedName = matchedName || fallbackSource.name;
      matchedUrl = matchedUrl || fallbackSource.url;
    }
  }

  const item: RollingRecommendationItem = {
    title,
    reason,
    suggested_source_name: matchedName || 'IDEAS / RePEc',
    search_url: matchedUrl || 'https://ideas.repec.org',
  };

  if (typeof rawItem.author === 'string' && rawItem.author.trim()) {
    item.author = rawItem.author.trim();
  }
  if (typeof rawItem.year === 'number' && Number.isFinite(rawItem.year)) {
    item.year = rawItem.year;
  }
  if (Array.isArray(rawItem.tags)) {
    item.tags = rawItem.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  }
  return item;
}

function clipEvolutionNarrative(text: string, maxLen = 500): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 3)}...`;
}

export function parseRollingBatchResponse(
  rawText: string,
  params: {
    prevReport: RollingBatchReport | null;
    batch6Papers: RollingBatchPaperInput[];
    officialSources: PaperSourceCatalog;
    createdAt?: string;
  }
): RollingBatchReport {
  const { prevReport, batch6Papers, officialSources, createdAt } = params;
  assertValidRollingInputs(prevReport, batch6Papers);

  const cleaned = stripPromptEcho(rawText);
  const validation = validateJsonStructure<Record<string, unknown>>(cleaned, ['markdown_report']);
  const parsed = validation.ok
    ? validation.data
    : parseAiJsonResponse<Record<string, unknown>>(
        cleaned,
        (val): val is Record<string, unknown> =>
          typeof val === 'object' && val !== null && !Array.isArray(val)
      );

  const markdownReport =
    typeof parsed.markdown_report === 'string' ? parsed.markdown_report.trim() : '';
  if (!markdownReport) {
    throw new Error('Rolling 报告 JSON 缺少非空 markdown_report 字段');
  }

  const rawRecs = Array.isArray(parsed.recommendations) ? parsed.recommendations : [];
  const recommendations: RollingRecommendationItem[] = rawRecs
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map((r) => resolveRecommendationSource(r, officialSources))
    .filter((r) => r.title.length > 0);

  const batchIndex = prevReport ? prevReport.batch_index + 1 : 1;
  const paperRange: [number, number] = [(batchIndex - 1) * 6 + 1, batchIndex * 6];
  const includedPaperIds = batch6Papers.map((p) => p.paper_id);
  const allIncludedPaperIds = Array.from(
    new Set([
      ...(prevReport?.carry_over_summary?.all_included_paper_ids ?? []),
      ...(prevReport?.included_paper_ids ?? []),
      ...includedPaperIds,
    ])
  );

  const rawCarry =
    parsed.carry_over_summary &&
    typeof parsed.carry_over_summary === 'object' &&
    !Array.isArray(parsed.carry_over_summary)
      ? (parsed.carry_over_summary as Record<string, unknown>)
      : {};

  // Always seed deterministic baseline topic counts from prevReport + current batch6Papers,
  // then merge any valid numeric counts returned by AI without dropping history or current tags.
  const topicCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(prevReport?.carry_over_summary?.topic_counts ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      topicCounts[k] = v;
    }
  }
  for (const p of batch6Papers) {
    const uniqueTags = new Set(p.tags.map((t) => t.trim()).filter(Boolean));
    for (const tag of uniqueTags) {
      topicCounts[tag] = (topicCounts[tag] ?? 0) + 1;
    }
  }
  if (
    rawCarry.topic_counts &&
    typeof rawCarry.topic_counts === 'object' &&
    !Array.isArray(rawCarry.topic_counts)
  ) {
    for (const [k, v] of Object.entries(rawCarry.topic_counts as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        topicCounts[k] = Math.max(topicCounts[k] ?? 0, v);
      }
    }
  }

  const methodologyProfile = Array.isArray(rawCarry.methodology_profile)
    ? rawCarry.methodology_profile.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [...(prevReport?.carry_over_summary?.methodology_profile ?? [])];

  const unresolvedQuestionsFocus = Array.isArray(rawCarry.unresolved_questions_focus)
    ? rawCarry.unresolved_questions_focus.filter(
        (s): s is string => typeof s === 'string' && s.trim().length > 0
      )
    : [];

  const recommendedTitlesHistory = Array.from(
    new Set([
      ...(prevReport?.carry_over_summary?.recommended_titles_history ?? []),
      ...(Array.isArray(rawCarry.recommended_titles_history)
        ? rawCarry.recommended_titles_history.filter(
            (s): s is string => typeof s === 'string' && s.trim().length > 0
          )
        : []),
      ...recommendations.map((r) => r.title),
    ])
  );

  const validPaperIdSet = new Set(allIncludedPaperIds);
  const currentBatchIdSet = new Set(includedPaperIds);
  const fingerprintMap = new Map<string, string>();
  for (const fp of prevReport?.carry_over_summary?.paper_one_line_fingerprints ?? []) {
    if (fp.paper_id && fp.line && validPaperIdSet.has(fp.paper_id)) {
      fingerprintMap.set(fp.paper_id, fp.line);
    }
  }
  if (Array.isArray(rawCarry.paper_one_line_fingerprints)) {
    for (const fp of rawCarry.paper_one_line_fingerprints) {
      if (fp && typeof fp === 'object') {
        const obj = fp as Record<string, unknown>;
        if (
          typeof obj.paper_id === 'string' &&
          typeof obj.line === 'string' &&
          obj.line.trim() &&
          validPaperIdSet.has(obj.paper_id) &&
          (currentBatchIdSet.has(obj.paper_id) || !fingerprintMap.has(obj.paper_id))
        ) {
          fingerprintMap.set(obj.paper_id, obj.line.trim());
        }
      }
    }
  }
  for (const p of batch6Papers) {
    if (!fingerprintMap.has(p.paper_id)) {
      const metadataSummary = `${p.author} (${p.year}) ${p.title}`.trim() || p.paper_id;
      fingerprintMap.set(p.paper_id, metadataSummary.slice(0, 60));
    }
  }

  const evolutionNarrativeRaw =
    typeof rawCarry.evolution_narrative === 'string' && rawCarry.evolution_narrative.trim()
      ? rawCarry.evolution_narrative
      : markdownReport.slice(0, 480);

  const carryOverSummary: RollingCarryOverSummary = {
    batch_index: batchIndex,
    cumulative_read_count: allIncludedPaperIds.length,
    all_included_paper_ids: allIncludedPaperIds,
    topic_counts: topicCounts,
    methodology_profile: methodologyProfile,
    unresolved_questions_focus: unresolvedQuestionsFocus,
    recommended_titles_history: recommendedTitlesHistory,
    paper_one_line_fingerprints: Array.from(fingerprintMap.entries()).map(([paper_id, line]) => ({
      paper_id,
      line,
    })),
    evolution_narrative: clipEvolutionNarrative(evolutionNarrativeRaw, 500),
  };

  return {
    batch_index: batchIndex,
    paper_range: paperRange,
    included_paper_ids: includedPaperIds,
    created_at: createdAt ?? new Date().toISOString(),
    markdown_report: markdownReport,
    recommendations,
    carry_over_summary: carryOverSummary,
  };
}

export async function generateRollingBatchReport(
  client: AiClient,
  config: AiProviderConfig,
  apiKey: string,
  params: {
    prevReport: RollingBatchReport | null;
    batch6Papers: RollingBatchPaperInput[];
    officialSources: PaperSourceCatalog;
  },
  options?: RollingBatchExecutionOptions
): Promise<RollingBatchReport> {
  const prompt = buildRollingPrompt({
    ...params,
    glossary: options?.glossary,
  });
  const glossaryHash = computeGlossaryHash(prompt.matchedGlossary);
  const cacheKey = buildAiCacheKey({
    taskType: 'rolling_batch',
    normalizedText: prompt.userPrompt,
    glossaryHash,
    modelId: `${config.provider}:${config.model}`,
  });

  const bypassCache = Boolean(options?.skipCache || options?.forceRefresh);
  if (options?.cache && !bypassCache) {
    const hit = options.cache.get<RollingBatchReport>(cacheKey);
    if (hit.hit) {
      return hit.value;
    }
  }

  const callParams = TASK_DEFAULT_CALL_PARAMS.rolling_batch;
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

  let result: RollingBatchReport;
  try {
    result = parseRollingBatchResponse(response.text, params);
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
    result = parseRollingBatchResponse(retryResponse.text, params);
  }

  if (options?.cache) {
    options.cache.set(cacheKey, result, {
      taskType: 'rolling_batch',
      modelId: config.model,
    });
  }

  return result;
}
