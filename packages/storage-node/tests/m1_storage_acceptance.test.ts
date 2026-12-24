import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildAutoReadingSessions,
  CORE_NOTE_FIELD_KEYS,
  createEmptyAiRefNotes,
  createEmptyUserNotes,
  DocxParserStub,
  EpubParserStub,
  parseManualSessionString,
  syncOpenQuestionsFromCriticalThinking,
  UnsupportedFormatStubError,
} from '@anti-economic/core';
import {
  bootstrapUserData,
  FsStorageAdapter,
} from '@anti-economic/storage-node';
import { buildMinimalPdfBuffer } from '../../core/tests/fixtures/minimal-pdf-builder.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function collectFilesRecursive(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFilesRecursive(full)));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('M1 Storage Acceptance: Isolation, Encoding, Two-Column PDF & Rebuild', () => {
  it('initializes 10 preset papers in isolated directories under system temp dir', async () => {
    const root = await makeTempDir('anti-econ-accept-init-');
    const { adapter, index, seededCount } = await bootstrapUserData(root);

    expect(seededCount).toBe(10);
    expect(index.papers).toHaveLength(10);

    const papersRoot = path.join(root, 'papers');
    const dirs = await fs.readdir(papersRoot);
    expect(dirs).toHaveLength(10);
    expect(new Set(dirs).size).toBe(10);

    for (const item of index.papers) {
      expect(dirs).toContain(item.dir_name);
      const bundle = await adapter.getPaperBundle(item.paper_id);
      expect(bundle.meta.paper_id).toBe(item.paper_id);
      expect(bundle.meta.source_rel_path).toBeNull();
      expect(bundle.meta.source_type).toBe('none');
      expect(await adapter.readPaperSourceBytes(item.paper_id)).toBeNull();
    }

    // Verify top-level files exist and contain valid JSON
    for (const topFile of [
      'app_config.json',
      'secrets.enc.json',
      'library_index.json',
      'reading_plan.json',
    ]) {
      const raw = await fs.readFile(path.join(root, topFile), 'utf8');
      expect(() => JSON.parse(raw)).not.toThrow();
    }
  });

  it('imports Ye Tan (1998) .md and GB18030 .txt into separate directories without Chinese mojibake', async () => {
    const root = await makeTempDir('anti-econ-accept-yetan-');
    const { adapter } = await bootstrapUserData(root);

    const mdPath = path.resolve(import.meta.dirname, '../../core/tests/fixtures/ye_tan_1998.md');
    const gbPath = path.resolve(
      import.meta.dirname,
      '../../core/tests/fixtures/ye_tan_1998_gb18030.txt'
    );

    const mdBundle = await adapter.importPaper({
      title: '“中国经济学”寻根（Markdown）',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      journal: '《中国社会科学》',
      tags: ['中国经济学', '经济思想史'],
      sourceFile: {
        fileName: 'ye_tan_1998.md',
        sourcePath: mdPath,
        sourceType: 'md',
      },
    });

    const gbBundle = await adapter.importPaper({
      title: '“中国经济学”寻根（GB18030）',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      journal: '《中国社会科学》',
      tags: ['语源考证'],
      sourceFile: {
        fileName: 'ye_tan_1998_gb18030.txt',
        sourcePath: gbPath,
        sourceType: 'txt',
      },
    });

    expect(mdBundle.meta.dir_name).not.toBe(gbBundle.meta.dir_name);
    expect(mdBundle.meta.paper_id).toBe('p011');
    expect(gbBundle.meta.paper_id).toBe('p012');

    expect(mdBundle.extractedText?.hasTextLayer).toBe(true);
    expect(mdBundle.extractedText?.fullText).toContain('中国现今经济学的“根”在哪里');
    expect(mdBundle.extractedText?.fullText).toContain('叶坦');
    expect(mdBundle.extractedText?.fullText).not.toContain('\ufffd');

    expect(gbBundle.extractedText?.hasTextLayer).toBe(true);
    expect(gbBundle.extractedText?.fullText).toContain('“中国经济学”寻根');
    expect(gbBundle.extractedText?.fullText).toContain('中国经济思想史');
    expect(gbBundle.extractedText?.fullText).not.toContain('\ufffd');

    // Original source bytes copied into each paper's source/ directory
    const mdBytesDisk = await adapter.readPaperSourceBytes(mdBundle.meta.paper_id);
    const gbBytesDisk = await adapter.readPaperSourceBytes(gbBundle.meta.paper_id);
    expect(mdBytesDisk).toEqual(new Uint8Array(await fs.readFile(mdPath)));
    expect(gbBytesDisk).toEqual(new Uint8Array(await fs.readFile(gbPath)));

    // Path traversal protection on source_rel_path
    await adapter.savePaperMeta(mdBundle.meta.paper_id, {
      ...mdBundle.meta,
      source_rel_path: '../../app_config.json',
    });
    await expect(adapter.readPaperSourceBytes(mdBundle.meta.paper_id)).rejects.toThrow(
      /traversal/i
    );
  });

  it('extracts two-column JS-generated PDF in left-then-right order and flags scanned PDF hasTextLayer === false', async () => {
    const root = await makeTempDir('anti-econ-accept-pdf-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const twoColumnPdf = buildMinimalPdfBuffer([
      {
        width: 612,
        height: 792,
        blocks: [
          { text: 'Journal Header Across Columns', x: 100, y: 745, fontSize: 14 },
          { text: 'Left Column Paragraph A', x: 50, y: 680, fontSize: 11 },
          { text: 'Right Column Paragraph C', x: 340, y: 680, fontSize: 11 },
          { text: 'Left Column Paragraph B', x: 50, y: 650, fontSize: 11 },
          { text: 'Right Column Paragraph D', x: 340, y: 650, fontSize: 11 },
          { text: 'Bottom Footer Note 1', x: 120, y: 40, fontSize: 10 },
        ],
      },
      {
        width: 612,
        height: 792,
        lines: ['Page 2 Conclusion Summary'],
      },
    ]);

    const twoColBundle = await adapter.importPaper({
      title: 'Two Column Economic Analysis',
      author: 'Test Researcher',
      year: 2026,
      sourceFile: {
        fileName: 'two_column.pdf',
        bytes: twoColumnPdf,
        sourceType: 'pdf',
      },
    });

    expect(twoColBundle.extractedText?.hasTextLayer).toBe(true);
    expect(twoColBundle.extractedText?.pageCount).toBe(2);
    const fullText = twoColBundle.extractedText?.fullText ?? '';
    expect(fullText).toContain('Journal Header Across Columns');
    expect(fullText).toContain('Page 2 Conclusion Summary');

    // Left column must appear before right column
    const idxLeftA = fullText.indexOf('Left Column Paragraph A');
    const idxLeftB = fullText.indexOf('Left Column Paragraph B');
    const idxRightC = fullText.indexOf('Right Column Paragraph C');
    const idxRightD = fullText.indexOf('Right Column Paragraph D');
    expect(idxLeftA).toBeGreaterThan(-1);
    expect(idxLeftB).toBeGreaterThan(idxLeftA);
    expect(idxRightC).toBeGreaterThan(idxLeftB);
    expect(idxRightD).toBeGreaterThan(idxRightC);

    // Multi-page scanned PDF without any text layer
    const scannedPdf = buildMinimalPdfBuffer([{ lines: [] }, { lines: [] }]);
    const scannedBundle = await adapter.importPaper({
      title: 'Scanned Archival Economics Paper',
      author: 'Archive Scan',
      year: 1955,
      sourceFile: {
        fileName: 'scanned_scan.pdf',
        bytes: scannedPdf,
        sourceType: 'pdf',
      },
    });

    expect(scannedBundle.extractedText?.pageCount).toBe(2);
    expect(scannedBundle.extractedText?.hasTextLayer).toBe(false);
    expect(scannedBundle.extractedText?.fullText).toBe('');
    expect(scannedBundle.extractedText?.warning).toBeTruthy();
  });

  it('handles DOCX/EPUB stub extensions explicitly without crashing storage', async () => {
    const docxStub = new DocxParserStub();
    const epubStub = new EpubParserStub();
    await expect(docxStub.parse(new Uint8Array(), 'a.docx')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );
    await expect(epubStub.parse(new Uint8Array(), 'b.epub')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );

    const root = await makeTempDir('anti-econ-accept-stubs-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const docxBundle = await adapter.importPaper({
      title: 'Reserved DOCX Paper',
      author: 'Author',
      year: 2026,
      sourceFile: {
        fileName: 'draft.docx',
        bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
        sourceType: 'docx',
      },
    });
    expect(docxBundle.extractedText?.hasTextLayer).toBe(false);
    expect(docxBundle.extractedText?.warning).toContain('DOCX');
  });

  it('survives heavy concurrent writes to notes_user and sessions without JSON corruption or temp residue', async () => {
    const root = await makeTempDir('anti-econ-accept-conc-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const p1 = await adapter.importPaper({
      title: 'Concurrent Paper 1',
      author: 'Author A',
      year: 2026,
    });
    const p2 = await adapter.importPaper({
      title: 'Concurrent Paper 2',
      author: 'Author B',
      year: 2026,
    });

    const ops: Array<Promise<unknown>> = [];
    for (let i = 1; i <= 25; i += 1) {
      const notes = createEmptyUserNotes();
      notes.basic_info = `Concurrent Note Rev ${i}`;
      notes.critical_thinking = `Question ${i}?`;
      notes.open_questions = syncOpenQuestionsFromCriticalThinking(notes.critical_thinking, []);
      ops.push(adapter.saveUserNotes(p1.meta.paper_id, notes));
      ops.push(
        adapter.appendReadingSessions(p1.meta.paper_id, [
          parseManualSessionString('10:00-10:10, 2026/12/23', ((i - 1) % 5 + 1) as 1 | 2 | 3 | 4 | 5),
        ])
      );
      if (i % 5 === 0) {
        ops.push(adapter.markPaperOpened(p1.meta.paper_id, `2026-12-23T12:${String(i).padStart(2, '0')}:00.000Z`));
        const aiRef = createEmptyAiRefNotes(p1.meta.paper_id, 'mock', { basic_info: 'AI' });
        aiRef.unlocked_fields.basic_info = true;
        ops.push(adapter.saveAiRefNotes(p1.meta.paper_id, aiRef));
      }
      ops.push(
        adapter.appendReadingSessions(p2.meta.paper_id, [
          parseManualSessionString('11:00-11:05, 2026/12/23', 1),
        ])
      );
    }

    await Promise.all(ops);

    const bundle1 = await adapter.getPaperBundle(p1.meta.paper_id);
    const bundle2 = await adapter.getPaperBundle(p2.meta.paper_id);
    expect(bundle1.sessions.sessions).toHaveLength(25);
    expect(bundle2.sessions.sessions).toHaveLength(25);
    expect(bundle1.notesUser.basic_info).toMatch(/^Concurrent Note Rev \d+$/);

    // Every JSON file on disk must parse cleanly and zero .tmp files remain
    const allFiles = await collectFilesRecursive(root);
    const tmpFiles = allFiles.filter((f) => f.endsWith('.tmp'));
    expect(tmpFiles).toHaveLength(0);

    const jsonFiles = allFiles.filter((f) => f.endsWith('.json'));
    expect(jsonFiles.length).toBeGreaterThanOrEqual(10);
    for (const jf of jsonFiles) {
      const content = await fs.readFile(jf, 'utf8');
      expect(() => JSON.parse(content)).not.toThrow();
    }
  });

  it('rebuilds complete library_index.json from paper subdirectories after deletion or corruption', async () => {
    const root = await makeTempDir('anti-econ-accept-rebuild-');
    const { adapter } = await bootstrapUserData(root);

    // Mark p001 read with midnight-split sessions and open questions
    const p1Notes = createEmptyUserNotes('2026-12-23T09:00:00.000Z');
    for (const key of CORE_NOTE_FIELD_KEYS) {
      p1Notes[key] = `Filled ${key}`;
    }
    p1Notes.critical_thinking = '问题一？\n问题二?';
    p1Notes.open_questions = syncOpenQuestionsFromCriticalThinking(p1Notes.critical_thinking, []);
    p1Notes.open_questions[0].resolved = true;
    p1Notes.no_other_supplement = true;

    await adapter.saveUserNotes('p001', p1Notes);
    await adapter.markPaperOpened('p001', '2026-12-23T23:40:00.000Z');
    const splitSessions = buildAutoReadingSessions({
      step: 3,
      start: new Date(2026, 11, 23, 23, 40, 0, 0),
      end: new Date(2026, 11, 24, 0, 15, 0, 0),
    });
    await adapter.appendReadingSessions('p001', splitSessions);

    // Partial notes on p004
    const p4Notes = createEmptyUserNotes();
    p4Notes.basic_info = 'Akerlof 1970';
    p4Notes.research_question = 'Quality uncertainty';
    await adapter.saveUserNotes('p004', p4Notes);

    // Import an 11th paper with source
    await adapter.importPaper({
      title: 'Extra Paper',
      author: 'Extra Author',
      year: 2026,
      sourceFile: {
        fileName: 'extra.md',
        bytes: Buffer.from('# Extra\nContent', 'utf8'),
        sourceType: 'md',
      },
    });

    const beforeDestroy = await adapter.listPapers();
    expect(beforeDestroy).toHaveLength(11);

    // Destroy library_index.json completely
    const indexPath = path.join(root, 'library_index.json');
    await fs.unlink(indexPath);

    const rebuilt = await adapter.readLibraryIndex();
    expect(rebuilt.papers).toHaveLength(11);

    const p1Rebuilt = rebuilt.papers.find((p) => p.paper_id === 'p001');
    expect(p1Rebuilt?.is_read).toBe(true);
    expect(p1Rebuilt?.completed_count).toBe(7);
    expect(p1Rebuilt?.missing_keys).toEqual([]);
    expect(p1Rebuilt?.total_minutes).toBe(35);
    expect(p1Rebuilt?.open_questions_count).toBe(2);
    expect(p1Rebuilt?.unresolved_questions_count).toBe(1);
    expect(p1Rebuilt?.last_opened_at).toBe('2026-12-23T23:40:00.000Z');
    expect(p1Rebuilt?.first_completed_at).toBeTruthy();

    const p4Rebuilt = rebuilt.papers.find((p) => p.paper_id === 'p004');
    expect(p4Rebuilt?.is_read).toBe(false);
    expect(p4Rebuilt?.completed_count).toBe(2);
    expect(p4Rebuilt?.missing_keys).toHaveLength(5);

    const p11Rebuilt = rebuilt.papers.find((p) => p.paper_id === 'p011');
    expect(p11Rebuilt?.has_source).toBe(true);
    expect(p11Rebuilt?.source_type).toBe('md');
  });

  it('contains zero hardcoded developer paths across all M1 source and test files', async () => {
    const repoRoot = path.resolve(import.meta.dirname, '../../..');
    const packagesDir = path.join(repoRoot, 'packages');
    const files = await collectFilesRecursive(packagesDir);

    const forbiddenUser = ['deng', 'haoyu'].join('');
    const forbiddenWechat = ['xwechat', 'files'].join('_');
    const violations: string[] = [];

    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      const lower = content.toLowerCase();
      if (lower.includes(forbiddenUser) || lower.includes(forbiddenWechat)) {
        violations.push(path.relative(repoRoot, file));
      }
    }

    expect(violations).toEqual([]);
  });
});
