import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAutoReadingSessions,
  canUnlockAiColumn,
  computeThreeCircleCounts,
  createEmptyAiRefNotes,
  createEmptyUserNotes,
  decodeTextBuffer,
  DefaultFriendShareAdapter,
  DocxParserStub,
  ECONOMICS_PRESET_DATA,
  EpubParserStub,
  filterLibraryItems,
  FIVE_STEP_DEFAULT_MINUTES,
  formatMissingColumnsSummary,
  getNoteCompletionDetail,
  InMemoryPluginRegistry,
  isPaperCompleted,
  isValidReadingSessionFormat,
  LocalGuestAuthAdapter,
  parseManualSessionString,
  READING_SESSION_REGEX,
  reconcileAiUnlockState,
  reorderPdfPageTextItems,
  selectContinueReadingPaper,
  selectCurrentUnreadMissingPaper,
  syncOpenQuestionsFromCriticalThinking,
  UnsupportedFormatStubError,
  updateManualSessionRecord,
  type LibraryIndexItem,
  type StorageAdapter,
} from '@anti-economic/core';

describe('M1 Core Presets & Domain Rules', () => {
  it('loads 10 preset papers, 5-step onion method [5,18,12,25,15], and official sources', () => {
    expect(ECONOMICS_PRESET_DATA.reading_list).toHaveLength(10);
    expect(ECONOMICS_PRESET_DATA.reading_workflow.steps.map((s) => s.default_timer_minutes)).toEqual([
      5, 18, 12, 25, 15,
    ]);
    expect([...FIVE_STEP_DEFAULT_MINUTES]).toEqual([5, 18, 12, 25, 15]);
    expect(ECONOMICS_PRESET_DATA.paper_sources.international_free.length).toBeGreaterThanOrEqual(5);
    expect(ECONOMICS_PRESET_DATA.paper_sources.chinese_official.length).toBeGreaterThanOrEqual(3);
  });

  it('evaluates 7-column completion & missing column labels accurately', () => {
    const notes = createEmptyUserNotes('2026-12-23T10:00:00.000Z');
    notes.basic_info = 'Radford (1945), Economica';
    notes.research_question = '战俘营中货币如何自发形成';
    notes.marginal_contribution = '以真实战俘营田野观察解释货币职能';
    notes.mechanism_or_identification = '香烟作为一般等价物与供需冲击';
    notes.no_other_supplement = true;

    expect(isPaperCompleted(notes)).toBe(false);
    const detail = getNoteCompletionDetail(notes);
    expect(detail.completedCount).toBe(5);
    expect(detail.keyCoreCompletedCount).toBe(1);
    expect(detail.totalCount).toBe(7);
    expect(detail.isRead).toBe(false);
    expect(detail.missingKeys).toEqual(['key_findings', 'critical_thinking']);
    expect(detail.missingLabels).toEqual(['核心结论', '我的批判与疑问']);
    expect(formatMissingColumnsSummary(detail)).toBe(
      '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
    );

    // Filling 5th column (key_findings) reaches 6/7 with 2 key-core columns -> read!
    notes.key_findings = '价格水平随配给烟草数量剧烈波动';
    expect(isPaperCompleted(notes)).toBe(true);
    expect(getNoteCompletionDetail(notes).completedCount).toBe(6);

    notes.critical_thinking = '为什么某些非吸烟者也愿意接受香烟？';
    expect(isPaperCompleted(notes)).toBe(true);
    expect(getNoteCompletionDetail(notes).completedCount).toBe(7);

    // Also test 7th column equivalence at the 4-column boundary (other_text vs no_other_supplement)
    const boundary = createEmptyUserNotes('2026-12-23T10:00:00.000Z');
    boundary.basic_info = 'Radford (1945), Economica';
    boundary.mechanism_or_identification = '香烟作为一般等价物与供需冲击';
    boundary.key_findings = '价格水平随配给烟草数量剧烈波动';
    expect(isPaperCompleted(boundary)).toBe(false);
    boundary.no_other_supplement = true;
    expect(isPaperCompleted(boundary)).toBe(true);
    boundary.no_other_supplement = false;
    expect(isPaperCompleted(boundary)).toBe(false);
    boundary.other_text = '补充：可对照货币银行学第一章';
    expect(isPaperCompleted(boundary)).toBe(true);
  });

  it('enforces anti-spoiler unlock & re-locks when user clears column', () => {
    const notes = createEmptyUserNotes();
    notes.basic_info = '我的初步理解';
    const aiRef = createEmptyAiRefNotes('p001', 'mock-model', {
      basic_info: 'AI 参照总结',
    });
    aiRef.unlocked_fields.basic_info = true;

    expect(canUnlockAiColumn(notes, aiRef, 'basic_info')).toBe(true);
    expect(canUnlockAiColumn(notes, aiRef, 'research_question')).toBe(false);

    notes.basic_info = '   ';
    expect(canUnlockAiColumn(notes, aiRef, 'basic_info')).toBe(false);
    const reconciled = reconcileAiUnlockState(notes, aiRef);
    expect(reconciled.unlocked_fields.basic_info).toBe(false);
  });

  it('syncs ? / ？ lines from critical_thinking while preserving id, createdAt and resolved', () => {
    const initial = syncOpenQuestionsFromCriticalThinking(
      '1. 工具变量满足排他性吗？\n一般观察没有问号\n2. What about external validity?',
      [],
      '2026-12-23T09:00:00.000Z'
    );
    expect(initial).toHaveLength(2);
    expect(initial[0].resolved).toBe(false);

    initial[0].resolved = true;
    const savedId = initial[0].id;
    const savedCreatedAt = initial[0].createdAt;

    const updated = syncOpenQuestionsFromCriticalThinking(
      '1. 工具变量满足排他性吗？\n新增质疑：样本是否有幸存者偏差?',
      initial,
      '2026-12-23T10:00:00.000Z'
    );

    expect(updated).toHaveLength(2);
    expect(updated[0].id).toBe(savedId);
    expect(updated[0].createdAt).toBe(savedCreatedAt);
    expect(updated[0].resolved).toBe(true);
    expect(updated[1].text).toContain('幸存者偏差');
    expect(updated[1].resolved).toBe(false);
  });

  it('validates HH:MM-HH:MM, YYYY/MM/DD, splits across midnight, and recalculates manual edits', () => {
    expect(READING_SESSION_REGEX.test('20:15-20:42, 2026/12/23')).toBe(true);
    expect(isValidReadingSessionFormat('20:15-20:42, 2026/12/23')).toBe(true);
    expect(isValidReadingSessionFormat('20:42-20:15, 2026/12/23')).toBe(false);
    expect(isValidReadingSessionFormat('25:00-25:10, 2026/12/23')).toBe(false);

    const start = new Date(2026, 11, 23, 23, 40, 0, 0);
    const end = new Date(2026, 11, 24, 0, 15, 0, 0);
    const split = buildAutoReadingSessions({ step: 2, start, end });

    expect(split).toHaveLength(2);
    expect(split[0].formatted).toBe('23:40-23:59, 2026/12/23');
    expect(split[0].duration_seconds).toBe(1200);
    expect(split[1].formatted).toBe('00:00-00:15, 2026/12/24');
    expect(split[1].duration_seconds).toBe(900);

    const manual = parseManualSessionString('09:10-09:40, 2026/12/24', 3);
    expect(manual.duration_seconds).toBe(1800);
    const edited = updateManualSessionRecord(manual, '09:10-10:00, 2026/12/24', 4);
    expect(edited.id).toBe(manual.id);
    expect(edited.step).toBe(4);
    expect(edited.duration_seconds).toBe(3000);
  });

  it('computes three circles, filters, and selects continue/missing papers properly', () => {
    const makeItem = (
      id: string,
      order: number,
      isRead: boolean,
      lastOpened: string | null
    ): LibraryIndexItem => ({
      paper_id: id,
      dir_name: `${id}_slug`,
      preset_id: order,
      title: `Paper ${id}`,
      chinese_title: `论文 ${id}`,
      author: 'Author',
      year: 2000,
      journal: 'AER',
      tags: ['macro'],
      tier_code: 'intuition',
      suggested_order: order,
      current_step: 0,
      is_read: isRead,
      completed_count: isRead ? 7 : 2,
      missing_keys: isRead ? [] : ['key_findings'],
      missing_labels: isRead ? [] : ['核心结论'],
      total_minutes: 10,
      open_questions_count: 0,
      unresolved_questions_count: 0,
      has_source: false,
      source_type: 'none',
      last_opened_at: lastOpened,
      first_completed_at: isRead ? '2026-12-23T12:00:00.000Z' : null,
      updated_at: '2026-12-23T12:00:00.000Z',
    });

    const initial = [
      makeItem('p002', 4, false, null),
      makeItem('p001', 1, false, null),
      makeItem('p004', 2, false, null),
    ];
    expect(computeThreeCircleCounts(initial)).toEqual({ total: 3, read: 0, unread: 3 });
    expect(selectContinueReadingPaper(initial)?.paper_id).toBe('p001');
    expect(selectCurrentUnreadMissingPaper(initial)?.paper_id).toBe('p001');

    const mixed = [
      makeItem('p001', 1, true, '2026-12-23T15:00:00.000Z'),
      makeItem('p004', 2, false, '2026-12-23T14:00:00.000Z'),
      makeItem('p002', 4, false, '2026-12-23T11:00:00.000Z'),
    ];
    expect(computeThreeCircleCounts(mixed)).toEqual({ total: 3, read: 1, unread: 2 });
    expect(filterLibraryItems(mixed, 'read')).toHaveLength(1);
    expect(filterLibraryItems(mixed, 'unread')).toHaveLength(2);
    expect(selectContinueReadingPaper(mixed)?.paper_id).toBe('p001');
    expect(selectCurrentUnreadMissingPaper(mixed)?.paper_id).toBe('p004');
  });

  it('decodes GB18030 fixture, reorders two-column PDF text, and exposes extension stubs', async () => {
    const gbPath = path.resolve(
      import.meta.dirname,
      'fixtures/ye_tan_1998_gb18030.txt'
    );
    const bytes = new Uint8Array(await fs.readFile(gbPath));
    const decoded = decodeTextBuffer(bytes);
    expect(decoded.encoding).toBe('gb18030');
    expect(decoded.text).toContain('“中国经济学”寻根');
    expect(decoded.text).toContain('叶坦');

    const reordered = reorderPdfPageTextItems(
      [
        { str: 'Title Across Columns', x: 100, y: 740, width: 400, height: 16 },
        { str: 'Right Col Line 1', x: 330, y: 680, width: 120, height: 12 },
        { str: 'Left Col Line 1', x: 70, y: 680, width: 120, height: 12 },
        { str: 'Right Col Line 2', x: 330, y: 660, width: 120, height: 12 },
        { str: 'Left Col Line 2', x: 70, y: 660, width: 120, height: 12 },
      ],
      600
    );
    expect(reordered).toBe(
      [
        'Title Across Columns',
        'Left Col Line 1',
        'Left Col Line 2',
        'Right Col Line 1',
        'Right Col Line 2',
      ].join('\n')
    );

    const docxStub = new DocxParserStub();
    const epubStub = new EpubParserStub();
    await expect(docxStub.parse(new Uint8Array(), 'a.docx')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );
    await expect(epubStub.parse(new Uint8Array(), 'b.epub')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );

    const auth = new LocalGuestAuthAdapter();
    expect(await auth.getSession()).toMatchObject({ mode: 'local_guest', userId: 'local' });

    const registry = new InMemoryPluginRegistry();
    registry.registerTranslator({
      id: 'mock_trans',
      name: 'Mock Translator',
      async translateSelection(text, targetLang) {
        return { translatedText: `[${targetLang}] ${text}`, targetLang, providerName: 'mock' };
      },
    });
    expect(registry.listTranslators()).toHaveLength(1);

    const fakeStorage = {
      async getPaperBundle() {
        return {
          meta: {
            paper_id: 'p001',
            dir_name: 'p001_test',
            preset_id: null,
            title: 'Test C:\\Users\\secret\\paper.pdf',
            chinese_title: '测试',
            author: 'Author',
            year: 2026,
            journal: 'JEP',
            nobel_laureate_work: false,
            nobel_year: null,
            is_jep_open_access: true,
            free_access_hint: '',
            tier: '',
            tier_code: 'custom',
            math_level: '',
            math_level_score: 0,
            suggested_stage: '',
            suggested_order: null,
            tags: [],
            reason: '',
            source_rel_path: null,
            source_type: 'none' as const,
            current_step: 1 as const,
            created_at: '',
            updated_at: '',
            last_opened_at: null,
          },
          notesUser: {
            ...createEmptyUserNotes(),
            basic_info: 'Key sk-1234567890abcdef123456 and /Users/alice/notes.md',
          },
          notesAiRef: null,
          sessions: {
            paper_id: 'p001',
            step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
            sessions: [],
            updated_at: '',
          },
          extractedText: null,
        };
      },
    } as unknown as StorageAdapter;

    const share = new DefaultFriendShareAdapter(fakeStorage);
    const pkg = await share.exportSanitizedPaperNotePackage('p001');
    expect(pkg.paper.title).not.toContain('C:\\Users\\secret');
    expect(pkg.notes_user.basic_info).not.toContain('sk-1234567890abcdef123456');
    expect(pkg.notes_user.basic_info).not.toContain('/Users/alice');
  });
});
