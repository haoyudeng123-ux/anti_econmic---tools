import type {
  AiProviderConfig,
  GlossaryEntry,
  PeriodReport,
  ReportPeriodType,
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

export interface PeriodReviewInput {
  period_type: ReportPeriodType;
  period_key: string;
  total_minutes: number;
  completed_papers: number;
  average_minutes_per_paper?: number;
  preferred_time_slot?: string;
  top_tags?: Array<{ tag: string; minutes: number; paperCount: number }>;
  completed_paper_titles?: string[];
  unresolved_questions_count?: number;
  weekly_target_minutes?: number;
  glossary?: readonly GlossaryEntry[];
}

export interface PeriodReviewExecutionOptions extends AiCallOptions {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
}

const PERIOD_LABEL: Record<ReportPeriodType, string> = {
  weekly: '周度',
  monthly: '月度',
  yearly: '年度',
};

export function buildPeriodReviewPrompt(input: PeriodReviewInput): {
  systemPrompt: string;
  userPrompt: string;
  matchedGlossary: GlossaryEntry[];
} {
  const periodLabel = PERIOD_LABEL[input.period_type];
  const systemPrompt = buildTaskSystemPrompt('period_review', {
    periodType: input.period_type,
    periodKey: input.period_key,
  });

  const { glossary: inputGlossary, ...statsPayload } = input;
  const statsJson = JSON.stringify(statsPayload, null, 2);
  const mergedGlossary = mergeGlossaryEntries(inputGlossary);
  const matchedGlossary = matchRelevantGlossaryEntries(statsJson, mergedGlossary, 12);
  const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

  const parts = [
    `<meta>\nperiod_type: ${input.period_type}\nperiod_key: ${input.period_key}\n</meta>`,
  ];
  if (glossaryLine) {
    parts.push(glossaryLine);
  }
  parts.push(
    `<source_text>\n=== ${periodLabel}统计数据 (${input.period_key}) ===\n${statsJson}\n</source_text>`
  );
  parts.push('请严格输出合法 JSON 对象。');

  return { systemPrompt, userPrompt: parts.join('\n\n'), matchedGlossary };
}

export function parsePeriodReviewResponse(
  rawText: string,
  meta: {
    period_type: ReportPeriodType;
    period_key: string;
    total_minutes: number;
    completed_papers: number;
    model_label: string;
    generated_at?: string;
  }
): PeriodReport {
  const cleaned = stripPromptEcho(rawText);
  const validation = validateJsonStructure<Record<string, unknown>>(cleaned, [
    'markdown_commentary',
  ]);
  const parsed = validation.ok
    ? validation.data
    : parseAiJsonResponse<Record<string, unknown>>(
        cleaned,
        (val): val is Record<string, unknown> =>
          typeof val === 'object' && val !== null && !Array.isArray(val)
      );

  const commentary =
    typeof parsed.markdown_commentary === 'string' ? parsed.markdown_commentary.trim() : '';
  if (!commentary) {
    throw new Error('周期成长点评 JSON 缺少非空 markdown_commentary 字段');
  }

  return {
    period_type: meta.period_type,
    period_key: meta.period_key,
    generated_at: meta.generated_at ?? new Date().toISOString(),
    model_label: meta.model_label,
    total_minutes: meta.total_minutes,
    completed_papers: meta.completed_papers,
    markdown_commentary: commentary,
  };
}

export async function generatePeriodReview(
  client: AiClient,
  config: AiProviderConfig,
  apiKey: string,
  input: PeriodReviewInput,
  options?: PeriodReviewExecutionOptions
): Promise<PeriodReport> {
  const prompt = buildPeriodReviewPrompt({
    ...input,
    glossary: options?.glossary ?? input.glossary,
  });
  const glossaryHash = computeGlossaryHash(prompt.matchedGlossary);
  const cacheKey = buildAiCacheKey({
    taskType: 'period_review',
    normalizedText: prompt.userPrompt,
    glossaryHash,
    modelId: `${config.provider}:${config.model}`,
  });

  const bypassCache = Boolean(options?.skipCache || options?.forceRefresh);
  if (options?.cache && !bypassCache) {
    const hit = options.cache.get<PeriodReport>(cacheKey);
    if (hit.hit) {
      return hit.value;
    }
  }

  const callParams = TASK_DEFAULT_CALL_PARAMS.period_review;
  const modelLabel = `${config.label || config.provider} (${config.model})`;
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

  let result: PeriodReport;
  try {
    result = parsePeriodReviewResponse(response.text, {
      period_type: input.period_type,
      period_key: input.period_key,
      total_minutes: input.total_minutes,
      completed_papers: input.completed_papers,
      model_label: modelLabel,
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
    result = parsePeriodReviewResponse(retryResponse.text, {
      period_type: input.period_type,
      period_key: input.period_key,
      total_minutes: input.total_minutes,
      completed_papers: input.completed_papers,
      model_label: modelLabel,
    });
  }

  if (options?.cache) {
    options.cache.set(cacheKey, result, {
      taskType: 'period_review',
      modelId: config.model,
    });
  }

  return result;
}
