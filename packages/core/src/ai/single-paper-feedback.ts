import {
  CORE_NOTE_FIELD_KEYS,
  type AiProviderConfig,
  type AiRefNotes,
  type CoreNoteFieldKey,
  type GlossaryEntry,
  type PaperMeta,
} from '../types/index.js';
import { AiResponseCache, buildAiCacheKey } from './cache.js';
import {
  AiClient,
  DEFAULT_PAPER_MAX_CHARS,
  parseAiJsonResponse,
  truncatePaperTextWithMeta,
  type AiCallOptions,
} from './client.js';
import {
  computeGlossaryHash,
  formatGlossaryPromptBlock,
  matchRelevantGlossaryEntries,
  mergeGlossaryEntries,
} from './glossary.js';
import { assessPdfPageTextQuality } from '../parser/pdf-layout.js';
import { stripPromptEcho, validateJsonStructure } from './output-guard.js';
import { buildTaskSystemPrompt, TASK_DEFAULT_CALL_PARAMS } from './prompts.js';

export interface SinglePaperFeedbackInput {
  paper: Pick<
    PaperMeta,
    'paper_id' | 'title' | 'chinese_title' | 'author' | 'year' | 'journal' | 'tags'
  > & {
    reason?: string;
  };
  fullText: string;
  maxChars?: number;
  glossary?: readonly GlossaryEntry[];
}

export interface AnalysisTaskExecutionOptions extends AiCallOptions {
  cache?: AiResponseCache;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
}

export function buildSinglePaperFeedbackPrompt(input: SinglePaperFeedbackInput): {
  systemPrompt: string;
  userPrompt: string;
  truncated: boolean;
  originalLength: number;
  matchedGlossary: GlossaryEntry[];
} {
  const { paper, fullText, maxChars = DEFAULT_PAPER_MAX_CHARS } = input;
  const clipped = truncatePaperTextWithMeta(fullText, maxChars);

  const systemPrompt = buildTaskSystemPrompt('single_paper_feedback');

  // Deliberately exclude any user notes to guarantee independent anti-spoiler AI reference.
  const metadataBlock = [
    `<meta>`,
    `paper_id: ${paper.paper_id}`,
    `title: ${paper.title}`,
    `chinese_title: ${paper.chinese_title || '（无）'}`,
    `author: ${paper.author}`,
    `year: ${paper.year}`,
    `journal: ${paper.journal || '（未知）'}`,
    `tags: ${paper.tags.join('、') || '（无）'}`,
    paper.reason ? `guide_reason: ${paper.reason}` : '',
    `</meta>`,
  ]
    .filter(Boolean)
    .join('\n');

  const mergedGlossary = mergeGlossaryEntries(input.glossary);
  const glossarySourceText = `${paper.title}\n${paper.tags.join(' ')}\n${clipped.text}`;
  const matchedGlossary = matchRelevantGlossaryEntries(glossarySourceText, mergedGlossary, 12);
  const glossaryLine = formatGlossaryPromptBlock(matchedGlossary);

  const sourceBody =
    clipped.text.trim() ||
    '（未提供正文，请结合元数据进行基础学术框架提示，并如实说明缺少全文细节）';

  const parts = [metadataBlock];
  if (glossaryLine) {
    parts.push(glossaryLine);
  }
  parts.push(`<source_text>\n${sourceBody}\n</source_text>`);
  parts.push('请严格输出合法 JSON 对象，包含上述 6 个键，每个值均为非空中文字符串。');

  return {
    systemPrompt,
    userPrompt: parts.join('\n\n'),
    truncated: clipped.truncated,
    originalLength: clipped.originalLength,
    matchedGlossary,
  };
}

export function parseSinglePaperFeedbackResponse(
  rawText: string,
  meta: {
    paper_id: string;
    model_label: string;
    generated_at?: string;
  }
): AiRefNotes {
  const cleaned = stripPromptEcho(rawText);
  const validation = validateJsonStructure<Record<string, unknown>>(
    cleaned,
    CORE_NOTE_FIELD_KEYS
  );
  const parsed = validation.ok
    ? validation.data
    : parseAiJsonResponse<Record<string, unknown>>(
        cleaned,
        (val): val is Record<string, unknown> =>
          typeof val === 'object' && val !== null && !Array.isArray(val)
      );

  const columns: Record<CoreNoteFieldKey, string> = {
    basic_info: '',
    research_question: '',
    marginal_contribution: '',
    mechanism_or_identification: '',
    key_findings: '',
    critical_thinking: '',
  };

  const missingKeys: string[] = [];
  for (const key of CORE_NOTE_FIELD_KEYS) {
    const val = parsed[key];
    if (typeof val !== 'string' || val.trim().length === 0) {
      missingKeys.push(key);
    } else {
      columns[key] = val.trim();
    }
  }

  if (missingKeys.length > 0) {
    throw new Error(`单篇 AI 反馈 JSON 缺少或为空的字段：${missingKeys.join(', ')}`);
  }

  return {
    paper_id: meta.paper_id,
    generated_at: meta.generated_at ?? new Date().toISOString(),
    model_label: meta.model_label,
    columns,
    unlocked_fields: {
      basic_info: false,
      research_question: false,
      marginal_contribution: false,
      mechanism_or_identification: false,
      key_findings: false,
      critical_thinking: false,
    },
  };
}

export async function generateSinglePaperFeedback(
  client: AiClient,
  config: AiProviderConfig,
  apiKey: string,
  input: SinglePaperFeedbackInput,
  options?: AnalysisTaskExecutionOptions
): Promise<AiRefNotes> {
  const mergedInput: SinglePaperFeedbackInput = {
    ...input,
    glossary: options?.glossary ?? input.glossary,
  };
  const bodySample = mergedInput.fullText.slice(0, DEFAULT_PAPER_MAX_CHARS).trim();
  if (bodySample.length > 0) {
    const quality = assessPdfPageTextQuality(bodySample);
    if (quality.quality === 'garbled') {
      throw new Error(
        `检测到该文献提取文本存在严重编码乱码（乱码率 ${Math.round(quality.garbleRatio * 100)}%），已自动拦截本次 AI 反馈请求以防止消耗无效 Token。建议更换带正常文本层的 PDF 或直接结合原文画面记录七栏笔记。`
      );
    }
  }
  const prompt = buildSinglePaperFeedbackPrompt(mergedInput);
  const glossaryHash = computeGlossaryHash(prompt.matchedGlossary);
  const cacheKey = buildAiCacheKey({
    taskType: 'single_paper_feedback',
    normalizedText: prompt.userPrompt,
    glossaryHash,
    modelId: `${config.provider}:${config.model}`,
  });

  const bypassCache = Boolean(options?.skipCache || options?.forceRefresh);
  if (options?.cache && !bypassCache) {
    const hit = options.cache.get<AiRefNotes>(cacheKey);
    if (hit.hit) {
      return hit.value;
    }
  }

  const callParams = TASK_DEFAULT_CALL_PARAMS.single_paper_feedback;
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

  let result: AiRefNotes;
  try {
    result = parseSinglePaperFeedbackResponse(response.text, {
      paper_id: input.paper.paper_id,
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
    result = parseSinglePaperFeedbackResponse(retryResponse.text, {
      paper_id: input.paper.paper_id,
      model_label: modelLabel,
    });
  }

  if (options?.cache) {
    options.cache.set(cacheKey, result, {
      taskType: 'single_paper_feedback',
      modelId: config.model,
    });
  }

  return result;
}
