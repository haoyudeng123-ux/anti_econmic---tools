import zlib from 'node:zlib';
import {
  classifyImportFormat,
  segmentPlainTextToParagraphs,
  type DocumentParserAdapter,
  type ExtractedTextPage,
  type PageFootnoteItem,
  type ParsedDocumentResult,
  type StructuredBlockType,
  type StructuredDocumentBlock,
  type StructuredParagraph,
} from '@anti-economic/core';

const MAX_ZIP_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 80 * 1024 * 1024;

function normalizeZipPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function resolveRelativeZipPath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0]!.split('?')[0]!;
  let decodedHref = cleanHref;
  try {
    decodedHref = decodeURIComponent(cleanHref);
  } catch {
    decodedHref = cleanHref;
  }
  const baseParts = normalizeZipPath(baseFilePath).split('/');
  baseParts.pop();
  const relParts = decodedHref.replace(/\\/g, '/').split('/');
  const combined = [...baseParts];
  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      combined.pop();
    } else {
      combined.push(part);
    }
  }
  return combined.join('/');
}

/**
 * Pure-Node RFC-1951 / PKZIP reader supporting stored (0) and DEFLATE (8) entries.
 */
export function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 22) {
    throw new Error('文件不是有效的 ZIP/DOCX/EPUB 归档（长度过短）。');
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= searchStart; i -= 1) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('未找到 ZIP 中央目录结尾标记，文件可能已损坏或不是标准 DOCX/EPUB 格式。');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (centralDirOffset + centralDirSize > buf.length) {
    throw new Error('ZIP 中央目录偏移越界，无法解析归档。');
  }

  const entries = new Map<string, Uint8Array>();
  let offset = centralDirOffset;
  let totalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (offset + 46 > buf.length) break;
    const sig = buf.readUInt32LE(offset);
    if (sig !== 0x02014b50) {
      throw new Error('ZIP 中央目录条目签名无效。');
    }

    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    const fileName = normalizeZipPath(
      buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    );
    offset += 46 + nameLen + extraLen + commentLen;

    if (!fileName || fileName.endsWith('/')) continue;
    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
      continue;
    }

    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) continue;

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let outBuf: Buffer;
    if (method === 0) {
      outBuf = Buffer.from(compressedSlice);
    } else if (method === 8) {
      outBuf = zlib.inflateRawSync(compressedSlice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
    } else {
      continue;
    }

    totalUncompressed += outBuf.byteLength;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('归档解压体积超过安全上限（80MB），已中止解析。');
    }

    entries.set(fileName, new Uint8Array(outBuf.buffer, outBuf.byteOffset, outBuf.byteLength));
  }

  return entries;
}

export function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function extractParagraphTextFromDocxXml(pXml: string): {
  text: string;
  headingLevel: number;
  footnoteRefIds: string[];
} {
  let headingLevel = 0;
  const styleMatch = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(pXml);
  if (styleMatch?.[1]) {
    const val = styleMatch[1].trim();
    const hMatch = /(?:heading|标题|title)\s*([1-6])?|^([1-3])$/i.exec(val);
    if (hMatch) {
      if (val.toLowerCase() === 'title') {
        headingLevel = 1;
      } else {
        headingLevel = Math.min(3, Math.max(1, Number(hMatch[1] || hMatch[2] || 2)));
      }
    }
  }

  const footnoteRefIds: string[] = [];
  const fnRefRegex = /<w:footnoteReference\b[^>]*w:id="([^"]+)"/gi;
  let fnMatch: RegExpExecArray | null;
  while ((fnMatch = fnRefRegex.exec(pXml)) !== null) {
    if (fnMatch[1]) {
      footnoteRefIds.push(fnMatch[1].trim());
    }
  }

  // Extract inline tokens in document order: <w:t>, <w:tab/>, <w:br/>, <w:cr/>
  const tokenRegex = /<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g;
  const parts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(pXml)) !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]));
    } else if (match[2] === 'tab') {
      parts.push('\t');
    } else {
      parts.push('\n');
    }
  }

  const text = parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, headingLevel, footnoteRefIds };
}

function extractDocxTableMarkdown(tblXml: string): { text: string; footnoteRefIds: string[] } {
  const rows: string[][] = [];
  const footnoteRefIds: string[] = [];
  const rowRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRegex.exec(tblXml)) !== null) {
    const cells: string[] = [];
    const cellRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rMatch[1]!)) !== null) {
      const pParts: string[] = [];
      const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
      let pMatch: RegExpExecArray | null;
      while ((pMatch = pRegex.exec(cMatch[1]!)) !== null) {
        const parsed = extractParagraphTextFromDocxXml(pMatch[1]!);
        if (parsed.text) pParts.push(parsed.text.replace(/\s+/g, ' '));
        footnoteRefIds.push(...parsed.footnoteRefIds);
      }
      cells.push(pParts.join(' ').replace(/\|/g, '\\|'));
    }
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }

  if (rows.length === 0) return { text: '', footnoteRefIds };
  const colCount = Math.max(...rows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return `| ${copy.join(' | ')} |`;
  };
  const header = padRow(rows[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map(padRow);
  return { text: [header, sep, ...body].join('\n'), footnoteRefIds };
}

interface RawDocxFootnote {
  id: string;
  text: string;
}

function extractDocxFootnotes(footnotesXml: string): RawDocxFootnote[] {
  const results: RawDocxFootnote[] = [];
  const fnRegex = /<w:footnote\b([^>]*)>([\s\S]*?)<\/w:footnote>/gi;
  let match: RegExpExecArray | null;
  while ((match = fnRegex.exec(footnotesXml)) !== null) {
    const attrs = match[1] ?? '';
    const innerXml = match[2] ?? '';

    const typeMatch = /\bw:type="([^"]+)"/i.exec(attrs);
    const fnType = typeMatch?.[1]?.trim().toLowerCase();
    if (fnType === 'separator' || fnType === 'continuationseparator') {
      continue;
    }

    const idMatch = /\bw:id="([^"]+)"/i.exec(attrs);
    const id = idMatch?.[1]?.trim() ?? '';
    const numericId = Number(id);
    if (!id || (Number.isFinite(numericId) && numericId <= 0 && fnType !== 'normal')) {
      continue;
    }

    const pTexts: string[] = [];
    const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = pRegex.exec(innerXml)) !== null) {
      const { text } = extractParagraphTextFromDocxXml(pMatch[1]!);
      if (text) pTexts.push(text);
    }
    const combined = pTexts.join(' ').replace(/\s+/g, ' ').trim();
    if (combined) {
      results.push({ id, text: combined });
    }
  }
  return results;
}

interface DocxExtractedBlock {
  text: string;
  blockType: StructuredBlockType;
  footnoteRefIds: string[];
}

function paginateDocxBlocks(
  rawBlocks: readonly DocxExtractedBlock[],
  allFootnotes: readonly RawDocxFootnote[],
  maxCharsPerPage = 3200
): { pages: ExtractedTextPage[]; paragraphs: StructuredParagraph[] } {
  interface PageDraft {
    pageNumber: number;
    items: Array<{ block: DocxExtractedBlock; paragraphIndex: number }>;
    refIds: Set<string>;
  }

  const pageDrafts: PageDraft[] = [];
  const paragraphs: StructuredParagraph[] = [];
  let current: PageDraft = { pageNumber: 1, items: [], refIds: new Set() };
  let currentLen = 0;

  for (let i = 0; i < rawBlocks.length; i += 1) {
    const block = rawBlocks[i]!;
    if (current.items.length > 0 && currentLen + block.text.length + 2 > maxCharsPerPage) {
      pageDrafts.push(current);
      current = { pageNumber: pageDrafts.length + 1, items: [], refIds: new Set() };
      currentLen = 0;
    }

    const pIndex = i + 1;
    paragraphs.push({
      index: pIndex,
      pageStart: current.pageNumber,
      pageEnd: current.pageNumber,
      blockType: block.blockType,
      text: block.text,
    });

    current.items.push({ block, paragraphIndex: pIndex });
    for (const refId of block.footnoteRefIds) {
      current.refIds.add(refId);
    }
    currentLen += block.text.length + 2;
  }

  if (current.items.length > 0 || (pageDrafts.length === 0 && allFootnotes.length > 0)) {
    pageDrafts.push(current);
  }

  const footnoteById = new Map<string, RawDocxFootnote>();
  for (const fn of allFootnotes) {
    footnoteById.set(fn.id, fn);
  }
  const assignedIds = new Set<string>();

  const pages: ExtractedTextPage[] = pageDrafts.map((draft) => {
    const blocks: StructuredDocumentBlock[] = draft.items.map((item, idx) => ({
      id: `p${draft.pageNumber}_b${idx + 1}`,
      pageNumber: draft.pageNumber,
      blockType: item.block.blockType,
      paragraphIndex: item.paragraphIndex,
      text: item.block.text,
    }));

    const pageFootnotes: PageFootnoteItem[] = [];
    for (const refId of draft.refIds) {
      const fn = footnoteById.get(refId);
      if (fn && !assignedIds.has(fn.id)) {
        assignedIds.add(fn.id);
        pageFootnotes.push({
          indexLabel: fn.id,
          text: fn.text,
          pageNumber: draft.pageNumber,
        });
      }
    }

    return {
      pageNumber: draft.pageNumber,
      text: blocks.map((b) => b.text).join('\n\n'),
      blocks,
      ...(pageFootnotes.length > 0 ? { footnotes: pageFootnotes } : {}),
      hasFootnoteRule: pageFootnotes.length > 0,
    };
  });

  // Attach any unreferenced footnotes (e.g. DOCX lacking explicit <w:footnoteReference>) to page 1
  const unassigned = allFootnotes.filter((fn) => !assignedIds.has(fn.id));
  if (unassigned.length > 0 && pages.length > 0) {
    const firstPage = pages[0]!;
    const extraFootnotes: PageFootnoteItem[] = unassigned.map((fn) => ({
      indexLabel: fn.id,
      text: fn.text,
      pageNumber: firstPage.pageNumber,
    }));
    firstPage.footnotes = [...(firstPage.footnotes ?? []), ...extraFootnotes];
    firstPage.hasFootnoteRule = firstPage.footnotes.length > 0;
  }

  return { pages, paragraphs };
}

export class DocxDocumentParser implements DocumentParserAdapter {
  readonly supportedTypes = ['docx'] as const;

  async parse(bytes: Uint8Array, _fileName: string): Promise<ParsedDocumentResult> {
    const entries = readZipEntries(bytes);
    const docBytes = entries.get('word/document.xml');
    if (!docBytes) {
      return {
        sourceType: 'docx',
        hasTextLayer: false,
        fullText: '',
        pageCount: 0,
        processingStrategy: classifyImportFormat('docx'),
        layoutVersion: '2.0.0',
        warning: '未能从 DOCX 文件中找到 word/document.xml 正文内容。',
      };
    }

    const xml = Buffer.from(docBytes).toString('utf8');
    const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml);
    const bodyXml = bodyMatch ? bodyMatch[1]! : xml;

    const footnotesBytes = entries.get('word/footnotes.xml');
    const allFootnotes = footnotesBytes
      ? extractDocxFootnotes(Buffer.from(footnotesBytes).toString('utf8'))
      : [];

    // Walk top-level <w:p> and <w:tbl> in order while ignoring paragraphs inside tables
    const extractedBlocks: DocxExtractedBlock[] = [];
    const blockRegex = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
    let match: RegExpExecArray | null;
    while ((match = blockRegex.exec(bodyXml)) !== null) {
      const snippet = match[0];
      if (snippet.startsWith('<w:tbl')) {
        const tableRes = extractDocxTableMarkdown(snippet);
        if (tableRes.text) {
          extractedBlocks.push({
            text: tableRes.text,
            blockType: 'body',
            footnoteRefIds: tableRes.footnoteRefIds,
          });
        }
      } else {
        const { text, headingLevel, footnoteRefIds } = extractParagraphTextFromDocxXml(snippet);
        if (!text) continue;
        if (headingLevel > 0) {
          extractedBlocks.push({
            text: `${'#'.repeat(headingLevel)} ${text}`,
            blockType: 'heading',
            footnoteRefIds,
          });
        } else {
          const isCaption = /^(?:table|figure|fig\.)\s+\d+\b[:.\s]?/i.test(text);
          extractedBlocks.push({
            text,
            blockType: isCaption ? 'caption' : 'body',
            footnoteRefIds,
          });
        }
      }
    }

    const fullText = extractedBlocks.map((b) => b.text).join('\n\n').trim();
    const { pages, paragraphs } =
      extractedBlocks.length > 0 || allFootnotes.length > 0
        ? paginateDocxBlocks(extractedBlocks, allFootnotes)
        : { pages: [], paragraphs: [] };

    return {
      sourceType: 'docx',
      hasTextLayer: fullText.length > 0,
      fullText,
      pageCount: pages.length || 1,
      pages: pages.length > 0 ? pages : [{ pageNumber: 1, text: '', blocks: [] }],
      paragraphs,
      processingStrategy: classifyImportFormat('docx'),
      layoutVersion: '2.0.0',
      encoding: 'utf-8',
      ...(fullText.length === 0 ? { warning: 'DOCX 文档正文为空或仅包含图片。' } : {}),
    };
  }
}

function htmlToMarkdown(rawHtml: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(rawHtml);
  let html = bodyMatch ? bodyMatch[1]! : rawHtml;

  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<h[4-6]\b[^>]*>([\s\S]*?)<\/h[4-6]>/gi, '\n\n#### $1\n\n')
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
      const cleaned = inner.replace(/<[^>]+>/g, '').trim();
      return cleaned ? `\n\n> ${cleaned}\n\n` : '';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|tr|ul|ol)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  return decodeXmlEntities(html)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export class EpubDocumentParser implements DocumentParserAdapter {
  readonly supportedTypes = ['epub'] as const;

  async parse(bytes: Uint8Array, _fileName: string): Promise<ParsedDocumentResult> {
    const entries = readZipEntries(bytes);
    const containerBytes = entries.get('META-INF/container.xml');
    let chapterPaths: string[] = [];

    if (containerBytes) {
      const containerXml = Buffer.from(containerBytes).toString('utf8');
      const rootfileMatch = /full-path="([^"]+)"/i.exec(containerXml);
      const opfPath = rootfileMatch?.[1] ? normalizeZipPath(rootfileMatch[1]) : null;
      const opfBytes = opfPath ? entries.get(opfPath) : undefined;

      if (opfPath && opfBytes) {
        const opfXml = Buffer.from(opfBytes).toString('utf8');
        const manifest = new Map<string, { href: string; mediaType: string }>();
        const itemRegex = /<item\b([^>]+?)\/?>/gi;
        let m: RegExpExecArray | null;
        while ((m = itemRegex.exec(opfXml)) !== null) {
          const attrs = m[1]!;
          const id = /\bid="([^"]+)"/i.exec(attrs)?.[1];
          const href = /\bhref="([^"]+)"/i.exec(attrs)?.[1];
          const mediaType = /\bmedia-type="([^"]+)"/i.exec(attrs)?.[1] ?? '';
          if (id && href) {
            manifest.set(id, { href, mediaType });
          }
        }

        const spineRegex = /<itemref\b[^>]*\bidref="([^"]+)"[^>]*\/?>/gi;
        while ((m = spineRegex.exec(opfXml)) !== null) {
          const idref = m[1]!;
          const item = manifest.get(idref);
          if (!item) continue;
          const isHtml =
            item.mediaType.includes('html') ||
            /\.(xhtml|html|htm)$/i.test(item.href);
          if (!isHtml) continue;
          const resolved = resolveRelativeZipPath(opfPath, item.href);
          if (entries.has(resolved)) {
            chapterPaths.push(resolved);
          }
        }
      }
    }

    // Fallback: scan all xhtml/html files if spine wasn't resolved
    if (chapterPaths.length === 0) {
      chapterPaths = Array.from(entries.keys())
        .filter((k) => /\.(xhtml|html|htm)$/i.test(k) && !/toc|nav/i.test(k))
        .sort();
    }

    const pages: ExtractedTextPage[] = [];
    const paragraphs: StructuredParagraph[] = [];

    for (const chPath of chapterPaths) {
      const rawBytes = entries.get(chPath);
      if (!rawBytes) continue;
      const md = htmlToMarkdown(Buffer.from(rawBytes).toString('utf8'));
      if (md.length > 0) {
        const pageNumber = pages.length + 1;
        const chapterParas = segmentPlainTextToParagraphs(md);
        const blocks: StructuredDocumentBlock[] = [];
        for (const p of chapterParas) {
          const globalIndex = paragraphs.length + 1;
          paragraphs.push({
            index: globalIndex,
            pageStart: pageNumber,
            pageEnd: pageNumber,
            blockType: p.blockType,
            text: p.text,
          });
          blocks.push({
            id: `p${pageNumber}_b${blocks.length + 1}`,
            pageNumber,
            blockType: p.blockType,
            paragraphIndex: globalIndex,
            text: p.text,
          });
        }

        pages.push({
          pageNumber,
          text: md,
          blocks,
        });
      }
    }

    const fullText = pages.map((p) => p.text).join('\n\n---\n\n').trim();
    return {
      sourceType: 'epub',
      hasTextLayer: fullText.length > 0,
      fullText,
      pageCount: pages.length || 1,
      pages: pages.length > 0 ? pages : [{ pageNumber: 1, text: '', blocks: [] }],
      paragraphs,
      processingStrategy: classifyImportFormat('epub'),
      layoutVersion: '2.0.0',
      encoding: 'utf-8',
      ...(fullText.length === 0 ? { warning: 'EPUB 文件未提取到可读文本章节。' } : {}),
    };
  }
}
