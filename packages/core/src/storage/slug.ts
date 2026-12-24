function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'for',
  'and',
  'to',
  'with',
  'by',
  'from',
]);

function extractAsciiTokens(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 0);
}

export function buildPaperDirSlug(input: {
  title: string;
  author?: string;
  year?: number;
  chinese_title?: string;
}): string {
  const authorTokens = extractAsciiTokens(input.author ?? '').filter((t) => t.length > 1);
  const titleTokens = extractAsciiTokens(input.title).filter((t) => !STOP_WORDS.has(t));
  const yearPart =
    typeof input.year === 'number' && Number.isFinite(input.year) && input.year > 0
      ? String(Math.trunc(input.year))
      : '';

  const parts: string[] = [];
  if (authorTokens.length > 0) {
    // Use surname (last token of first author) or first token
    parts.push(authorTokens[authorTokens.length - 1]);
  }
  if (yearPart) {
    parts.push(yearPart);
  }
  if (titleTokens.length > 0) {
    parts.push(...titleTokens.slice(0, 4));
  } else {
    parts.push(`doc_${fnv1aHex(`${input.title}|${input.chinese_title ?? ''}|${input.author ?? ''}`)}`);
  }

  const rawSlug = parts.join('_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!rawSlug) {
    return `paper_${fnv1aHex(JSON.stringify(input))}`;
  }
  return rawSlug.slice(0, 48).replace(/_+$/g, '');
}

export function buildPaperDirName(paperId: string, slug: string): string {
  const safeId = paperId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeSlug = slug.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return safeSlug ? `${safeId}_${safeSlug}` : safeId;
}

export function allocateNextPaperId(existingPaperIds: readonly string[]): string {
  let maxNum = 0;
  for (const id of existingPaperIds) {
    const match = /^p(\d+)$/i.exec(id.trim());
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }
  return `p${String(maxNum + 1).padStart(3, '0')}`;
}
