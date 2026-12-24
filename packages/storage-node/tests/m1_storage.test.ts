import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEmptyAiRefNotes,
  createEmptyUserNotes,
  parseManualSessionString,
} from '@anti-economic/core';
import {
  bootstrapUserData,
  FsStorageAdapter,
  migrateDataDirectory,
  resolveDataRoot,
} from '@anti-economic/storage-node';
import { buildMinimalPdfBuffer } from '../../core/tests/fixtures/minimal-pdf-builder.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('M1 Storage Node & One-Folder-Per-Paper Engine', () => {
  it('resolves portable, custom, and default user data roots', () => {
    const custom = resolveDataRoot({
      customDir: '/tmp/my-custom-data',
      executableDir: '/app',
      appUserDataDir: '/user-data',
      dirExists: () => true,
    });
    expect(custom.mode).toBe('custom');

    const portable = resolveDataRoot({
      executableDir: '/app',
      appUserDataDir: '/user-data',
      dirExists: (p) => p.endsWith('portable-data'),
    });
    expect(portable.mode).toBe('portable');
    expect(portable.rootDir).toBe(path.resolve('/app', 'portable-data'));

    const def = resolveDataRoot({
      executableDir: '/app',
      appUserDataDir: '/user-data',
      dirExists: () => false,
    });
    expect(def.mode).toBe('default');
    expect(def.rootDir).toBe(path.resolve('/user-data', 'AntiEconomicData'));
  });

  it('bootstraps 10 preset papers into independent folders and rebuilds deleted/corrupted index', async () => {
    const root = await makeTempDir('anti-econ-boot-');
    const res = await bootstrapUserData(root);
    expect(res.seededCount).toBe(10);
    expect(res.index.papers).toHaveLength(10);
    expect(res.index.papers[0].suggested_order).toBe(1);
    expect(res.index.papers[0].author).toContain('Radford');

    // Second bootstrap is idempotent
    const res2 = await bootstrapUserData(root);
    expect(res2.seededCount).toBe(0);
    expect(res2.index.papers).toHaveLength(10);

    // Check one-folder-per-paper structure
    const p1Dir = path.join(root, 'papers', res.index.papers[0].dir_name);
    const entries = await fs.readdir(p1Dir);
    expect(entries).toEqual(
      expect.arrayContaining([
        'meta.json',
        'source',
        'extracted_text.json',
        'sessions.json',
        'notes_user.json',
        'notes_ai_ref.json',
      ])
    );

    // Delete & corrupt library_index.json -> automatic self-healing rebuild
    const indexPath = path.join(root, 'library_index.json');
    await fs.writeFile(indexPath, '{corrupted json', 'utf8');
    const healed = await res.adapter.readLibraryIndex();
    expect(healed.papers).toHaveLength(10);

    await fs.unlink(indexPath);
    const healed2 = await res.adapter.readLibraryIndex();
    expect(healed2.papers).toHaveLength(10);
  });

  it('imports ye_tan_1998.md, GB18030 .txt, multi-page PDF, and scanned PDF accurately', async () => {
    const root = await makeTempDir('anti-econ-import-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const mdPath = path.resolve(
      import.meta.dirname,
      '../../core/tests/fixtures/ye_tan_1998.md'
    );
    const gbPath = path.resolve(
      import.meta.dirname,
      '../../core/tests/fixtures/ye_tan_1998_gb18030.txt'
    );

    const mdBundle = await adapter.importPaper({
      title: '“中国经济学”寻根 (MD)',
      author: '叶坦',
      year: 1998,
      journal: '《中国社会科学》',
      sourceFile: {
        fileName: 'ye_tan_1998.md',
        sourcePath: mdPath,
        sourceType: 'md',
      },
    });
    expect(mdBundle.extractedText?.hasTextLayer).toBe(true);
    expect(mdBundle.extractedText?.fullText).toContain('中国现今经济学的“根”在哪里');
    expect(mdBundle.meta.source_rel_path).toBe('source/ye_tan_1998.md');

    const gbBundle = await adapter.importPaper({
      title: '“中国经济学”寻根 (GB18030)',
      author: '叶坦',
      year: 1998,
      journal: '《中国社会科学》',
      sourceFile: {
        fileName: 'ye_tan_1998_gb18030.txt',
        sourcePath: gbPath,
        sourceType: 'txt',
      },
    });
    expect(gbBundle.extractedText?.hasTextLayer).toBe(true);
    expect(gbBundle.extractedText?.fullText).toContain('语源考证');

    const pdfBytes = buildMinimalPdfBuffer([
      { lines: ['Page 1: Empirical Economics', 'Credibility Revolution'] },
      { lines: ['Page 2: Difference in Differences'] },
    ]);
    const pdfBundle = await adapter.importPaper({
      title: 'Minimal Multi-page Test PDF',
      author: 'Test Author',
      year: 2026,
      sourceFile: {
        fileName: 'sample.pdf',
        bytes: pdfBytes,
        sourceType: 'pdf',
      },
    });
    expect(pdfBundle.extractedText?.pageCount).toBe(2);
    expect(pdfBundle.extractedText?.hasTextLayer).toBe(true);
    expect(pdfBundle.extractedText?.fullText).toContain('Credibility Revolution');
    expect(pdfBundle.extractedText?.fullText).toContain('Difference in Differences');

    const scannedPdfBytes = buildMinimalPdfBuffer([{ lines: [] }]);
    const scannedBundle = await adapter.importPaper({
      title: 'Scanned PDF Without Text Layer',
      author: 'Scanner',
      year: 2026,
      sourceFile: {
        fileName: 'scanned.pdf',
        bytes: scannedPdfBytes,
        sourceType: 'pdf',
      },
    });
    expect(scannedBundle.extractedText?.pageCount).toBe(1);
    expect(scannedBundle.extractedText?.hasTextLayer).toBe(false);
    expect(scannedBundle.extractedText?.warning).toBeTruthy();
  });

  it('handles concurrent writes safely without JSON corruption and migrates data directories', async () => {
    const root = await makeTempDir('anti-econ-conc-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const imported = await adapter.importPaper({
      title: 'Concurrent Write Paper',
      author: 'Writer',
      year: 2026,
    });
    const paperId = imported.meta.paper_id;

    // Concurrent note saves & session appends on the same paper
    const ops: Array<Promise<unknown>> = [];
    for (let i = 1; i <= 15; i += 1) {
      const notes = createEmptyUserNotes();
      notes.basic_info = `Revision ${i}`;
      ops.push(adapter.saveUserNotes(paperId, notes));
      ops.push(
        adapter.appendReadingSessions(paperId, [
          parseManualSessionString('10:00-10:05, 2026/12/23', 1),
        ])
      );
    }
    await Promise.all(ops);

    const bundle = await adapter.getPaperBundle(paperId);
    expect(bundle.notesUser.basic_info).toBe('Revision 15');
    expect(bundle.sessions.sessions).toHaveLength(15);

    // Anti-spoiler physical isolation check
    const aiRef = createEmptyAiRefNotes(paperId, 'mock-ai', {
      basic_info: 'AI reference',
    });
    aiRef.unlocked_fields.basic_info = true;
    await adapter.saveAiRefNotes(paperId, aiRef);

    const clearedNotes = createEmptyUserNotes();
    await adapter.saveUserNotes(paperId, clearedNotes);
    const afterClear = await adapter.getPaperBundle(paperId);
    expect(afterClear.notesAiRef?.unlocked_fields.basic_info).toBe(false);

    // Migrate data directory
    const targetRoot = await makeTempDir('anti-econ-migrated-');
    const migratedAdapter = await migrateDataDirectory(root, targetRoot);
    const migratedList = await migratedAdapter.listPapers();
    expect(migratedList).toHaveLength(1);
    expect(migratedList[0].paper_id).toBe(paperId);
    const cfg = await migratedAdapter.readAppConfig();
    expect(cfg.data_dir_mode).toBe('custom');
  });
});
