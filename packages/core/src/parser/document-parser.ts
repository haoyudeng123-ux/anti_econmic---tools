import type {
  ExtractedTextPage,
  PaperSourceType,
  StructuredDocumentBlock,
  StructuredParagraph,
} from '../types/index.js';
import { decodeTextBuffer, type SupportedTextEncoding } from './encoding.js';
import { segmentPlainTextToParagraphs } from './paragraph-segmenter.js';

export type FormatProcessingStrategy =
  | 'background_textify_with_canvas'
  | 'direct_structured_editable';

export function classifyImportFormat(
  sourceType: Exclude<PaperSourceType, 'none'>
): FormatProcessingStrategy {
  return sourceType === 'pdf'
    ? 'background_textify_with_canvas'
    : 'direct_structured_editable';
}

export interface ParsedDocumentResult {
  sourceType: Exclude<PaperSourceType, 'none'>;
  hasTextLayer: boolean;
  fullText: string;
  pageCount: number;
  pages?: ExtractedTextPage[];
  paragraphs?: StructuredParagraph[];
  processingStrategy?: FormatProcessingStrategy;
  layoutVersion?: string;
  encoding?: SupportedTextEncoding;
  warning?: string;
}

export interface DocumentParserAdapter {
  readonly supportedTypes: ReadonlyArray<Exclude<PaperSourceType, 'none'>>;
  parse(bytes: Uint8Array, fileName: string): Promise<ParsedDocumentResult>;
}

export class UnsupportedFormatStubError extends Error {
  readonly format: 'docx' | 'epub';

  constructor(format: 'docx' | 'epub') {
    super(
      `${format.toUpperCase()} 解析扩展接口已预留，首版重点支持 PDF 与 Markdown/TXT 原文解析。`
    );
    this.name = 'UnsupportedFormatStubError';
    this.format = format;
  }
}

export function inferSourceTypeFromFileName(
  fileName: string
): Exclude<PaperSourceType, 'none'> | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.txt')) return 'txt';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.epub')) return 'epub';
  return null;
}

export class TextMarkdownParser implements DocumentParserAdapter {
  readonly supportedTypes = ['md', 'txt'] as const;

  async parse(bytes: Uint8Array, fileName: string): Promise<ParsedDocumentResult> {
    const inferred = inferSourceTypeFromFileName(fileName);
    const sourceType: 'md' | 'txt' = inferred === 'md' ? 'md' : 'txt';
    const { text, encoding } = decodeTextBuffer(bytes);
    const trimmed = text.replace(/\r\n/g, '\n');
    const paragraphs = segmentPlainTextToParagraphs(trimmed);
    const blocks: StructuredDocumentBlock[] = paragraphs.map((p, idx) => ({
      id: `p1_b${idx + 1}`,
      pageNumber: 1,
      blockType: p.blockType,
      paragraphIndex: p.index,
      text: p.text,
    }));

    return {
      sourceType,
      hasTextLayer: trimmed.trim().length > 0,
      fullText: trimmed,
      pageCount: 1,
      pages: [{ pageNumber: 1, text: trimmed, blocks }],
      paragraphs,
      processingStrategy: classifyImportFormat(sourceType),
      layoutVersion: '2.0.0',
      encoding,
    };
  }
}

export class DocxParserStub implements DocumentParserAdapter {
  readonly supportedTypes = ['docx'] as const;

  async parse(_bytes: Uint8Array, _fileName: string): Promise<ParsedDocumentResult> {
    throw new UnsupportedFormatStubError('docx');
  }
}

export class EpubParserStub implements DocumentParserAdapter {
  readonly supportedTypes = ['epub'] as const;

  async parse(_bytes: Uint8Array, _fileName: string): Promise<ParsedDocumentResult> {
    throw new UnsupportedFormatStubError('epub');
  }
}
