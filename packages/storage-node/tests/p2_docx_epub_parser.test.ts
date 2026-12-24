import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bootstrapUserData,
  DocxDocumentParser,
  EpubDocumentParser,
  readZipEntries,
  type FsStorageAdapter,
} from '../src/index.js';

/** Minimal valid ZIP archive builder (supports stored=0 and deflate=8) for real DOCX/EPUB tests */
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

    // Local file header (30 bytes + name + data)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(0, 14); // CRC (not checked by reader)
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, dataBuf);

    // Central directory header (46 bytes + name)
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

describe('Plugin 2: Zero-Dependency DOCX & EPUB Parser + Storage Import', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-econ-p2-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: false });
    adapter = boot.adapter;
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('parses deflated DOCX headings, Chinese/English paragraphs, XML entities, and tables', async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>一、双重差分法与最低工资实证</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Card &amp; Krueger (1994) 利用新泽西州自然实验检验就业效应。</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>组别</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>平均就业变化</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>新泽西州</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>+0.59</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;

    const docxBytes = buildZipArchive([
      { name: 'word/document.xml', content: documentXml, deflate: true },
    ]);

    const entries = readZipEntries(docxBytes);
    expect(entries.has('word/document.xml')).toBe(true);

    const parser = new DocxDocumentParser();
    const parsed = await parser.parse(docxBytes, 'minimum_wage.docx');
    expect(parsed.sourceType).toBe('docx');
    expect(parsed.hasTextLayer).toBe(true);
    expect(parsed.fullText).toContain('# 一、双重差分法与最低工资实证');
    expect(parsed.fullText).toContain('Card & Krueger (1994)');
    expect(parsed.fullText).toContain('| 组别 | 平均就业变化 |');
    expect(parsed.fullText).toContain('| 新泽西州 | +0.59 |');

    // End-to-end import into FsStorageAdapter (one-paper-one-folder)
    const bundle = await adapter.importPaper({
      title: 'Minimum Wage Empirical Note',
      author: 'Test Author',
      year: 2026,
      sourceFile: {
        fileName: 'minimum_wage.docx',
        sourceType: 'docx',
        bytes: docxBytes,
      },
    });
    expect(bundle.meta.source_type).toBe('docx');
    expect(bundle.extractedText?.hasTextLayer).toBe(true);
    expect(bundle.extractedText?.fullText).toContain('新泽西州');
  });

  it('parses multi-chapter EPUB in OPF spine order and supports chapter pagination', async () => {
    const containerXml = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

    const opfXml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

    const ch1Html = `<html><body><h1>第一章 信息不对称</h1><p>Akerlof 用二手车市场阐述逆向选择。</p></body></html>`;
    const ch2Html = `<html><body><h2>第二章 信号传递</h2><p>Spence 分析教育文凭的信号作用。</p></body></html>`;

    const epubBytes = buildZipArchive([
      { name: 'mimetype', content: 'application/epub+zip', deflate: false },
      { name: 'META-INF/container.xml', content: containerXml, deflate: true },
      { name: 'OEBPS/content.opf', content: opfXml, deflate: true },
      { name: 'OEBPS/text/ch1.xhtml', content: ch1Html, deflate: true },
      { name: 'OEBPS/text/ch2.xhtml', content: ch2Html, deflate: true },
    ]);

    const parser = new EpubDocumentParser();
    const parsed = await parser.parse(epubBytes, 'info_econ.epub');
    expect(parsed.sourceType).toBe('epub');
    expect(parsed.hasTextLayer).toBe(true);
    expect(parsed.pageCount).toBe(2);
    expect(parsed.pages?.[0]?.text).toContain('# 第一章 信息不对称');
    expect(parsed.pages?.[1]?.text).toContain('## 第二章 信号传递');

    const bundle = await adapter.importPaper({
      title: 'Information Economics Reader',
      author: 'Test Author',
      year: 2026,
      sourceFile: {
        fileName: 'info_econ.epub',
        sourceType: 'epub',
        bytes: epubBytes,
      },
    });
    expect(bundle.meta.source_type).toBe('epub');
    expect(bundle.extractedText?.pageCount).toBe(2);
    expect(bundle.extractedText?.fullText).toContain('信号传递');
  });
});
