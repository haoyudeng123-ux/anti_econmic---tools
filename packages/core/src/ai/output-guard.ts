export interface PromptSourceWrapOptions {
  title?: string;
  chineseTitle?: string;
  targetLang?: string;
  segmentLabel?: string;
  glossaryLine?: string;
  tailContext?: string;
}

export interface WrappedSourcePrompt {
  systemGuard: string;
  metaBlock: string;
  wrappedSource: string;
  userPrompt: string;
}

export interface PromptEchoMetaHints {
  title?: string;
  chineseTitle?: string;
  paperId?: string;
  targetLang?: string;
}

export type JsonValidationResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export const PROMPT_NO_ECHO_INSTRUCTION =
  '仅输出翻译结果正文，绝对不要输出或复述 <meta>、论文标题、目标语言、段号提示或 <source_text> 标签本身。';

/**
 * 将待处理原文隔离包裹在 <source_text> 中，并将论文标题、目标语言等元信息放于 <meta> 边界内。
 */
export function wrapSourceTextForPrompt(
  sourceText: string,
  options: PromptSourceWrapOptions = {}
): WrappedSourcePrompt {
  const metaLines: string[] = [];
  if (options.title?.trim()) metaLines.push(`title: ${options.title.trim()}`);
  if (options.chineseTitle?.trim()) metaLines.push(`chinese_title: ${options.chineseTitle.trim()}`);
  if (options.targetLang?.trim()) metaLines.push(`target_language: ${options.targetLang.trim()}`);
  if (options.segmentLabel?.trim()) metaLines.push(`segment: ${options.segmentLabel.trim()}`);

  const metaBlock =
    metaLines.length > 0 ? `<meta>\n${metaLines.join('\n')}\n</meta>` : '';
  const wrappedSource = `<source_text>\n${sourceText.trim()}\n</source_text>`;

  const parts: string[] = [];
  if (metaBlock) parts.push(metaBlock);
  if (options.glossaryLine?.trim()) parts.push(options.glossaryLine.trim());
  if (options.tailContext?.trim()) parts.push(`[前文衔接] ${options.tailContext.trim()}`);
  parts.push(wrappedSource);

  return {
    systemGuard: PROMPT_NO_ECHO_INSTRUCTION,
    metaBlock,
    wrappedSource,
    userPrompt: parts.join('\n\n'),
  };
}

function stripOuterCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function normalizeForSimilarity(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

function isEchoingTitle(line: string, hints?: PromptEchoMetaHints): boolean {
  if (!hints) return false;
  const normLine = normalizeForSimilarity(line);
  if (!normLine || normLine.length < 4) return false;

  const candidates = [hints.title, hints.chineseTitle]
    .filter((t): t is string => Boolean(t && t.trim()))
    .map(normalizeForSimilarity)
    .filter((t) => t.length >= 4);

  for (const titleNorm of candidates) {
    if (normLine === titleNorm) return true;
    if (
      normLine.length >= Math.floor(titleNorm.length * 0.75) &&
      normLine.length <= Math.ceil(titleNorm.length * 1.35) &&
      (titleNorm.includes(normLine) || normLine.includes(titleNorm))
    ) {
      return true;
    }
  }
  return false;
}

const ECHO_LINE_PATTERNS: ReadonlyArray<RegExp> = [
  /^\s*(?:论文|Paper|Title)\s*[:：].*$/i,
  /^\s*(?:中文标题|Chinese\s*Title)\s*[:：].*$/i,
  /^\s*(?:目标语言|Target\s*Language)\s*[:：].*(?:第\s*\d+\s*\/\s*\d+\s*段|paragraphs?)?.*$/i,
  /^\s*(?:当前翻译|Translating)\s*[:：]\s*第?\s*\d+\s*页?.*$/i,
  /^\s*(?:段号|Segment|Paragraph)\s*[:：].*$/i,
  /^\s*\[(?:术语表|前文衔接|上下文|Context|Glossary)\].*$/i,
  /^\s*(?:译文|Translation)\s*[:：]\s*$/i,
];

function stripLeadingEchoLines(
  text: string,
  metaHints?: PromptEchoMetaHints,
  allowSingleLineTitleEcho = false
): string {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0) {
    const first = lines[0].trim();
    if (!first) {
      lines.shift();
      continue;
    }

    const matchesEchoPattern = ECHO_LINE_PATTERNS.some((re) => re.test(first));
    if (matchesEchoPattern) {
      lines.shift();
      continue;
    }

    const hasRemainingContent = lines.slice(1).some((l) => l.trim().length > 0);
    if ((hasRemainingContent || allowSingleLineTitleEcho) && isEchoingTitle(first, metaHints)) {
      lines.shift();
      continue;
    }

    break;
  }
  return lines.join('\n').trim();
}

/**
 * 清洗模型输出中意外回显的 <meta>/<source_text>/<translation> 标签、代码围栏与前导元信息提示行。
 */
export function stripPromptEcho(
  rawOutput: string,
  metaHints?: PromptEchoMetaHints
): string {
  if (!rawOutput) return '';

  let cleaned = stripOuterCodeFences(rawOutput);
  cleaned = cleaned.replace(/<meta>[\s\S]*?<\/meta>/gi, '').trim();

  if (/<source_text>[\s\S]*?<\/source_text>/i.test(cleaned)) {
    const hasTranslationBlock = /<translation>[\s\S]*?<\/translation>/i.test(cleaned);
    const withoutSourceBlock = cleaned
      .replace(/<source_text>[\s\S]*?<\/source_text>/gi, '')
      .replace(/<\/?(?:translation|meta)>/gi, '')
      .trim();
    const meaningfulOutside = stripLeadingEchoLines(
      stripOuterCodeFences(withoutSourceBlock),
      metaHints,
      true
    );
    if (hasTranslationBlock || meaningfulOutside.length > 0) {
      cleaned = withoutSourceBlock;
    }
  }

  cleaned = cleaned.replace(/<\/?(?:source_text|translation|meta)>/gi, '').trim();
  cleaned = stripLeadingEchoLines(cleaned, metaHints);

  // Strip code fences that appeared after leading echo lines, then re-strip any inner echo/tags
  const unfencedAfterEcho = stripOuterCodeFences(cleaned);
  if (unfencedAfterEcho !== cleaned) {
    cleaned = unfencedAfterEcho
      .replace(/<\/?(?:source_text|translation|meta)>/gi, '')
      .trim();
    cleaned = stripLeadingEchoLines(cleaned, metaHints);
  }

  const finalLines = cleaned.split(/\r?\n/);
  if (finalLines.length > 0) {
    const inlinePrefix = finalLines[0].match(/^\s*(?:译文|Translation)\s*[:：]\s*(.+)$/i);
    if (inlinePrefix && inlinePrefix[1].trim().length > 0) {
      finalLines[0] = inlinePrefix[1].trim();
      cleaned = finalLines.join('\n').trim();
    }
  }

  return cleaned;
}

function extractJsonCandidate(raw: string): string {
  const unfenced = stripOuterCodeFences(raw);
  if (
    (unfenced.startsWith('{') && unfenced.endsWith('}')) ||
    (unfenced.startsWith('[') && unfenced.endsWith(']'))
  ) {
    return unfenced;
  }

  const objStart = unfenced.indexOf('{');
  const objEnd = unfenced.lastIndexOf('}');
  const arrStart = unfenced.indexOf('[');
  const arrEnd = unfenced.lastIndexOf(']');

  if (objStart !== -1 && objEnd > objStart && (arrStart === -1 || objStart < arrStart)) {
    return unfenced.slice(objStart, objEnd + 1);
  }
  if (arrStart !== -1 && arrEnd > arrStart) {
    return unfenced.slice(arrStart, arrEnd + 1);
  }
  return unfenced;
}

/**
 * 校验并解析 AI 返回的 JSON 结构，剥离代码围栏与前后杂文并校验必填字段。
 */
export function validateJsonStructure<T = Record<string, unknown>>(
  rawOutput: string,
  requiredKeys?: readonly string[]
): JsonValidationResult<T> {
  const candidate = extractJsonCandidate(rawOutput);
  if (!candidate) {
    return { ok: false, error: 'Empty output: no JSON payload found.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Invalid JSON: ${msg}` };
  }

  if (parsed === null || typeof parsed !== 'object') {
    return { ok: false, error: 'Parsed JSON is not an object or array.' };
  }

  if (requiredKeys && requiredKeys.length > 0) {
    if (Array.isArray(parsed)) {
      return { ok: false, error: 'Expected JSON object with required keys, received array.' };
    }
    const record = parsed as Record<string, unknown>;
    const missing = requiredKeys.filter((k) => !(k in record) || record[k] === undefined);
    if (missing.length > 0) {
      return { ok: false, error: `Missing required JSON keys: ${missing.join(', ')}` };
    }
  }

  return { ok: true, data: parsed as T };
}
