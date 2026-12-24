import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AiResponseCache,
  classifyImportFormat,
  createEmptyAnnotationsFile,
  createEmptyUserNotes,
} from '@anti-economic/core';
import {
  bootstrapUserData,
  DocxDocumentParser,
  FsStorageAdapter,
  migrateDataDirectory,
} from '../src/index.js';
import { buildMinimalPdfBuffer } from '../../core/tests/fixtures/minimal-pdf-builder.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildZipArchive(
  files: Array<{ name: string; content: string | Uint8Array; deflate?: boolean }>
): Uint8Array {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf =
      typeof f.content === 'string' ? Buffer.from(f.content, 'utf8') : Buffer.from(f.content);
    const useDeflate = Boolean(f.deflate);
    const dataBuf = useDeflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = useDeflate ? 8 : 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const combined = Buffer.concat([...localChunks, centralDirBuf, eocd]);
  return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('R3/R5/R6 Storage: Format Routing, Footnotes, Annotations, Glossary/Cache & Migration', () => {
  it('classifies import formats into background_textify_with_canvas vs direct_structured_editable', () => {
    expect(classifyImportFormat('pdf')).toBe('background_textify_with_canvas');
    expect(classifyImportFormat('docx')).toBe('direct_structured_editable');
    expect(classifyImportFormat('epub')).toBe('direct_structured_editable');
    expect(classifyImportFormat('md')).toBe('direct_structured_editable');
    expect(classifyImportFormat('txt')).toBe('direct_structured_editable');
  });

  it('extracts DOCX footnotes from word/footnotes.xml while skipping separators and builds structured blocks/paragraphs', async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>1 Introduction</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>We examine startup taxes</w:t></w:r>
      <w:r><w:footnoteReference w:id="1"/></w:r>
      <w:r><w:t> and angel funding</w:t></w:r>
      <w:r><w:footnoteReference w:id="2"/></w:r>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

    const footnotesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
  <w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
  <w:footnote w:id="1"><w:p><w:r><w:t>QSBS refers to Section 1202 qualified small business stock.</w:t></w:r></w:p></w:footnote>
  <w:footnote w:id="2"><w:p><w:r><w:t>Data cover 2004-2017 PitchBook investments.</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

    const docxBytes = buildZipArchive([
      { name: 'word/document.xml', content: documentXml, deflate: true },
      { name: 'word/footnotes.xml', content: footnotesXml, deflate: true },
    ]);

    const parser = new DocxDocumentParser();
    const parsed = await parser.parse(docxBytes, 'qsbs_study.docx');
    expect(parsed.processingStrategy).toBe('direct_structured_editable');
    expect(parsed.layoutVersion).toBe('2.0.0');
    expect(parsed.paragraphs).toHaveLength(2);
    expect(parsed.paragraphs?.[0]?.blockType).toBe('heading');
    expect(parsed.pages?.[0]?.hasFootnoteRule).toBe(true);
    expect(parsed.pages?.[0]?.footnotes).toEqual([
      {
        indexLabel: '1',
        text: 'QSBS refers to Section 1202 qualified small business stock.',
        pageNumber: 1,
      },
      {
        indexLabel: '2',
        text: 'Data cover 2004-2017 PitchBook investments.',
        pageNumber: 1,
      },
    ]);

    const root = await makeTempDir('anti-econ-r3-docx-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const pdfBytes = buildMinimalPdfBuffer([
      {
        width: 612,
        height: 792,
        lines: ['First PDF paragraph.', 'Second PDF paragraph.'],
      },
    ]);
    const pdfBundle = await adapter.importPaper({
      title: 'PDF Paper',
      author: 'Author',
      year: 2025,
      sourceFile: { fileName: 'paper.pdf', bytes: pdfBytes, sourceType: 'pdf' },
    });
    expect(pdfBundle.extractedText?.processingStrategy).toBe('background_textify_with_canvas');
    expect(pdfBundle.extractedText?.layoutVersion).toBe('2.0.0');

    const mdBundle = await adapter.importPaper({
      title: 'Markdown Paper',
      author: 'Author',
      year: 2025,
      sourceFile: {
        fileName: 'paper.md',
        bytes: Buffer.from('# Title\n\nParagraph one.\n\nParagraph two.', 'utf8'),
        sourceType: 'md',
      },
    });
    expect(mdBundle.extractedText?.processingStrategy).toBe('direct_structured_editable');
    expect(mdBundle.extractedText?.layoutVersion).toBe('2.0.0');
    expect(mdBundle.extractedText?.paragraphs).toHaveLength(3);
  });

  it('persists annotations.json non-destructively, upgrades legacy extracted_text.json, and backfills first_completed_at', async () => {
    const root = await makeTempDir('anti-econ-r3-ann-');
    const { adapter } = await bootstrapUserData(root, { seedPresets: false });

    const originalMd = Buffer.from('# Heading\n\nFirst body sentence.\n\nSecond body sentence.', 'utf8');
    const bundle = await adapter.importPaper({
      title: 'Annotation Test Paper',
      author: 'Researcher',
      year: 2026,
      sourceFile: {
        fileName: 'study.md',
        bytes: originalMd,
        sourceType: 'md',
      },
    });
    const paperId = bundle.meta.paper_id;

    // Empty annotations by default
    const emptyAnn = await adapter.readPaperAnnotations(paperId);
    expect(emptyAnn.paper_id).toBe(paperId);
    expect(emptyAnn.items).toEqual([]);

    // Save annotations concurrently & verify source file untouched byte-for-byte
    const annFile = createEmptyAnnotationsFile(paperId);
    annFile.items.push({
      id: 'ann_1',
      paper_id: paperId,
      target: 'source_text',
      pageNumber: 1,
      paragraphIndex: 2,
      startOffset: 0,
      endOffset: 10,
      quote: 'First body',
      color: 'butter',
      noteText: 'Key identification assumption',
      linkedNoteField: 'mechanism_or_identification',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    });

    const saved = await adapter.savePaperAnnotations(paperId, annFile);
    expect(saved.items).toHaveLength(1);

    const reloadedBundle = await adapter.getPaperBundle(paperId);
    expect(reloadedBundle.annotations?.items[0]?.quote).toBe('First body');
    const diskSourceBytes = await adapter.readPaperSourceBytes(paperId);
    expect(diskSourceBytes).toEqual(new Uint8Array(originalMd));

    // Legacy extracted_text.json without layoutVersion gets upgraded by ensureStructuredText
    await adapter.saveExtractedText(paperId, {
      hasTextLayer: true,
      fullText: 'Legacy Paragraph One\n\nLegacy Paragraph Two',
      pageCount: 1,
      pages: [{ pageNumber: 1, text: 'Legacy Paragraph One\n\nLegacy Paragraph Two' }],
    });
    const upgraded = await adapter.ensureStructuredText(paperId);
    expect(upgraded?.layoutVersion).toBe('2.0.0');
    expect(upgraded?.paragraphs?.length).toBeGreaterThanOrEqual(2);

    // Non-destructive first_completed_at backfill on historical qualifying paper (4 cols incl. 2 key core)
    const paperDir = path.join(root, 'papers', bundle.meta.dir_name);
    const legacyNotes = createEmptyUserNotes('2026-10-01T12:00:00.000Z');
    legacyNotes.basic_info = 'Author 2026';
    legacyNotes.research_question = 'Question';
    legacyNotes.mechanism_or_identification = 'DID';
    legacyNotes.key_findings = 'Positive effect';
    legacyNotes.first_completed_at = null;
    await fs.writeFile(
      path.join(paperDir, 'notes_user.json'),
      JSON.stringify(legacyNotes, null, 2),
      'utf8'
    );

    const backfilledBundle = await adapter.getPaperBundle(paperId);
    expect(backfilledBundle.notesUser.first_completed_at).toBe('2026-10-01T12:00:00.000Z');
    const rebuiltIndex = await adapter.rebuildLibraryIndex();
    const item = rebuiltIndex.papers.find((p) => p.paper_id === paperId);
    expect(item?.is_read).toBe(true);
    expect(item?.first_completed_at).toBe('2026-10-01T12:00:00.000Z');
  });

  it('persists glossary.json & ai_cache.json and migrates them in migrateDataDirectory', async () => {
    const srcRoot = await makeTempDir('anti-econ-r3-src-');
    const dstRoot = await makeTempDir('anti-econ-r3-dst-');

    const srcAdapter = new FsStorageAdapter(srcRoot);
    await srcAdapter.initialize();

    const savedGlossary = await srcAdapter.saveGlossary([
      { term_en: 'custom_vc_term', term_zh: '自定义风投术语', domain: 'vc_finance' },
      { term_en: 'QSBS', term_zh: '小企业合格股票（覆盖）', domain: 'vc_finance' },
    ]);
    expect(savedGlossary.some((g) => g.term_en === 'custom_vc_term')).toBe(true);
    expect(savedGlossary.find((g) => g.term_en === 'QSBS')?.term_zh).toBe(
      '小企业合格股票（覆盖）'
    );

    const cache = new AiResponseCache();
    cache.set(
      'k_test_1',
      { translatedText: '测试缓存译文' },
      { taskType: 'selection_translate', modelId: 'gpt-4o-mini' }
    );
    await srcAdapter.saveAiCache(cache.toFile());
    expect((await srcAdapter.readAiCache()).entries).toHaveLength(1);

    const dstAdapter = await migrateDataDirectory(srcRoot, dstRoot);
    const migratedGlossary = await dstAdapter.readGlossary();
    expect(migratedGlossary.some((g) => g.term_en === 'custom_vc_term')).toBe(true);
    const migratedCache = await dstAdapter.readAiCache();
    expect(migratedCache.entries).toHaveLength(1);
    expect(migratedCache.entries[0]?.key).toBe('k_test_1');

    await dstAdapter.clearAiCache();
    expect((await dstAdapter.readAiCache()).entries).toHaveLength(0);
  });
});
