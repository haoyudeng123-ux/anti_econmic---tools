import { describe, expect, it } from 'vitest';
import {
  ALL_NOTE_FIELD_KEYS,
  buildAutoReadingSessions,
  buildLibraryIndexFromBundles,
  buildPaperDirName,
  buildPaperDirSlug,
  buildSanitizedPaperNotePackage,
  canUnlockAiColumn,
  computeThreeCircleCounts,
  computeTotalMinutesFromSessions,
  computeTotalSecondsFromSessions,
  CORE_NOTE_FIELD_KEYS,
  createEmptyAiRefNotes,
  createEmptyPaperSessionsFile,
  createEmptyUserNotes,
  decodeTextBuffer,
  DefaultFriendShareAdapter,
  DocxParserStub,
  ECONOMICS_METHODOLOGY_GUIDE,
  ECONOMICS_PRESET_DATA,
  EpubParserStub,
  filterLibraryItems,
  FIVE_STEP_DEFAULT_MINUTES,
  formatMissingColumnsSummary,
  getNoteCompletionDetail,
  getRollingMilestoneProgress,
  isLibraryIndexConsistent,
  isPaperCompleted,
  isValidReadingSessionFormat,
  LocalGuestAuthAdapter,
  NOTE_FIELD_LABELS,
  parseFormattedSessionComponents,
  parseManualSessionString,
  READING_SESSION_REGEX,
  recalculateStepDurationsFromSessions,
  reconcileAiUnlockState,
  reorderPdfPageTextItems,
  selectContinueReadingPaper,
  selectCurrentUnreadMissingPaper,
  SEVENTH_NOTE_FIELD_META,
  syncOpenQuestionsFromCriticalThinking,
  TextMarkdownParser,
  UnsupportedFormatStubError,
  updateManualSessionRecord,
  withUpdatedCompletionTimestamp,
  type CoreNoteFieldKey,
  type LibraryIndexItem,
  type PaperMeta,
  type StorageAdapter,
  type UserNotes,
} from '@anti-economic/core';

function makeFilledUserNotes(overrides: Partial<UserNotes> = {}): UserNotes {
  return {
    ...createEmptyUserNotes('2026-12-23T08:00:00.000Z'),
    basic_info: 'Radford (1945), Economica — 二战战俘营中的香烟货币与自发市场秩序。',
    research_question: '无中央银行与法定货币的封闭战俘营中，交易媒介与价格机制如何自发形成？',
    marginal_contribution: '用真实田野观察揭示货币起源、通货膨胀与价格管制的微观机理。',
    mechanism_or_identification: '基于配给制度与红十字会包裹冲击的直接观察与相对价格追踪。',
    key_findings: '香烟成为一般等价物；配给增加引发物价上涨，价格管制诱发黑市套利。',
    critical_thinking: '战俘营封闭环境是否限制了长期资本积累机制的外部有效性？',
    other_text: '',
    no_other_supplement: true,
    ...overrides,
  };
}

function makeIndexItem(overrides: Partial<LibraryIndexItem> & { paper_id: string }): LibraryIndexItem {
  const isRead = overrides.is_read ?? false;
  return {
    dir_name: `${overrides.paper_id}_slug`,
    preset_id: null,
    title: `Title ${overrides.paper_id}`,
    chinese_title: `中文标题 ${overrides.paper_id}`,
    author: 'Author',
    year: 2000,
    journal: 'AER',
    tags: ['economics'],
    tier_code: 'intuition',
    suggested_order: null,
    current_step: 0,
    is_read: isRead,
    completed_count: isRead ? 7 : 0,
    missing_keys: isRead ? [] : [...ALL_NOTE_FIELD_KEYS],
    missing_labels: isRead ? [] : ALL_NOTE_FIELD_KEYS.map((k) => NOTE_FIELD_LABELS[k]),
    total_minutes: 0,
    open_questions_count: 0,
    unresolved_questions_count: 0,
    has_source: false,
    source_type: 'none',
    last_opened_at: null,
    first_completed_at: isRead ? '2026-12-23T12:00:00.000Z' : null,
    updated_at: '2026-12-23T12:00:00.000Z',
    ...overrides,
  };
}

describe('M1 Acceptance: Presets Integrity', () => {
  it('matches all 10 preset papers from Radford (1945) to Xiaodong Zhu (2012)', () => {
    const expectedPapers = [
      { id: 1, author: 'R. A. Radford', year: 1945, order: 1, title: 'The Economic Organisation of a P.O.W. Camp', jep: false },
      { id: 2, author: 'F. A. Hayek', year: 1945, order: 4, title: 'The Use of Knowledge in Society', jep: false },
      { id: 3, author: 'Ronald H. Coase', year: 1960, order: 5, title: 'The Problem of Social Cost', jep: false },
      { id: 4, author: 'George A. Akerlof', year: 1970, order: 2, title: "The Market for 'Lemons': Quality Uncertainty and the Market Mechanism", jep: false },
      { id: 5, author: 'Richard H. Thaler', year: 2018, order: 6, title: 'From Cashews to Nudges: The Evolution of Behavioral Economics', jep: false },
      { id: 6, author: 'David Card & Alan B. Krueger', year: 1994, order: 8, title: 'Minimum Wages and Employment: A Case Study of the Fast-Food Industry in New Jersey and Pennsylvania', jep: false },
      { id: 7, author: 'Joshua D. Angrist & Jörn-Steffen Pischke', year: 2010, order: 9, title: 'The Credibility Revolution in Empirical Economics: How Better Research Design Is Taking the Con out of Econometrics', jep: true },
      { id: 8, author: 'Milton Friedman', year: 1968, order: 7, title: 'The Role of Monetary Policy', jep: false },
      { id: 9, author: 'Abhijit V. Banerjee & Esther Duflo', year: 2007, order: 3, title: 'The Economic Lives of the Poor', jep: true },
      { id: 10, author: 'Xiaodong Zhu', year: 2012, order: 10, title: "Understanding China's Growth: Past, Present, and Future", jep: true },
    ];

    expect(ECONOMICS_PRESET_DATA.reading_list).toHaveLength(10);
    for (let i = 0; i < expectedPapers.length; i += 1) {
      const actual = ECONOMICS_PRESET_DATA.reading_list[i];
      const expected = expectedPapers[i];
      expect(actual.id).toBe(expected.id);
      expect(actual.author).toBe(expected.author);
      expect(actual.year).toBe(expected.year);
      expect(actual.suggested_order).toBe(expected.order);
      expect(actual.title).toBe(expected.title);
      expect(actual.is_jep_open_access).toBe(expected.jep);
      expect(actual.status).toBe('unread');
      expect(actual.completed).toBe(false);
    }

    const orders = ECONOMICS_PRESET_DATA.reading_list
      .map((p) => p.suggested_order)
      .sort((a, b) => a - b);
    expect(orders).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('provides 5-step reading durations [5, 18, 12, 25, 15], 6+1 note template, and official paper sources', () => {
    expect([...FIVE_STEP_DEFAULT_MINUTES]).toEqual([5, 18, 12, 25, 15]);
    expect(ECONOMICS_PRESET_DATA.reading_workflow.name).toBe('分层剥洋葱五步精读法');
    expect(ECONOMICS_PRESET_DATA.reading_workflow.total_estimated_minutes).toBe('65-85');
    expect(
      ECONOMICS_PRESET_DATA.reading_workflow.steps.map((s) => ({
        step: s.step,
        mins: s.default_timer_minutes,
      }))
    ).toEqual([
      { step: 1, mins: 5 },
      { step: 2, mins: 18 },
      { step: 3, mins: 12 },
      { step: 4, mins: 25 },
      { step: 5, mins: 15 },
    ]);

    // 6+1 note template
    expect(ECONOMICS_PRESET_DATA.note_template.fields.map((f) => f.key)).toEqual([...CORE_NOTE_FIELD_KEYS]);
    expect(ALL_NOTE_FIELD_KEYS).toEqual([...CORE_NOTE_FIELD_KEYS, 'other']);
    expect(SEVENTH_NOTE_FIELD_META.key).toBe('other');
    expect(SEVENTH_NOTE_FIELD_META.order).toBe(7);
    expect(SEVENTH_NOTE_FIELD_META.noSupplementLabel).toBe('无其他补充');

    // Official retrieval sources
    const intlUrls = ECONOMICS_PRESET_DATA.paper_sources.international_free.map((s) => s.url);
    expect(intlUrls).toEqual([
      'https://www.aeaweb.org',
      'https://www.nber.org',
      'https://www.ssrn.com',
      'https://ideas.repec.org',
      'https://cepr.org/voxeu',
    ]);
    const cnNames = ECONOMICS_PRESET_DATA.paper_sources.chinese_official.map((s) => s.name);
    expect(cnNames.some((n) => n.includes('国家哲学社会科学文献中心'))).toBe(true);
    expect(cnNames.some((n) => n.includes('CNKI'))).toBe(true);
    expect(ECONOMICS_PRESET_DATA.paper_sources.recommended_chinese_journals).toEqual([
      '经济研究',
      '经济学（季刊）',
      '管理世界',
      '世界经济',
      '中国工业经济',
    ]);
    expect(ECONOMICS_PRESET_DATA.paper_sources.university_library_databases.map((d) => d.name)).toEqual([
      'EconLit (EBSCO)',
      'JSTOR',
      'ScienceDirect / Wiley / Oxford Academic / University of Chicago Press',
    ]);
    expect(ECONOMICS_METHODOLOGY_GUIDE.noteCompletionRules.coreColumnsCount).toBe(6);
    expect(ECONOMICS_METHODOLOGY_GUIDE.noteCompletionRules.milestoneBatchSize).toBe(6);
  });
});

describe('M1 Acceptance: Read Status & Missing Columns Boundaries', () => {
  it('treats all-empty and whitespace-only core fields as unread', () => {
    const empty = createEmptyUserNotes();
    expect(isPaperCompleted(empty)).toBe(false);
    const emptyDetail = getNoteCompletionDetail(empty);
    expect(emptyDetail.completedCount).toBe(0);
    expect(emptyDetail.isRead).toBe(false);
    expect(emptyDetail.missingKeys).toEqual([...ALL_NOTE_FIELD_KEYS]);

    // Core 6 filled with whitespace/tabs/newlines only -> still 0/7
    const whitespaceCore = createEmptyUserNotes();
    for (const key of CORE_NOTE_FIELD_KEYS) {
      whitespaceCore[key] = '   \n\t\r\n  ';
    }
    whitespaceCore.other_text = ' \t\n ';
    expect(isPaperCompleted(whitespaceCore)).toBe(false);
    expect(getNoteCompletionDetail(whitespaceCore).completedCount).toBe(0);
  });

  it('requires >= 4 columns (with >= 2 from cols 4/5/6) and accepts 7th column text OR no_other_supplement=true', () => {
    const threeKeyCoreOnly = {
      ...createEmptyUserNotes('2026-12-23T08:00:00.000Z'),
      mechanism_or_identification: '基于配给制度与红十字会包裹冲击的直接观察与相对价格追踪。',
      key_findings: '香烟成为一般等价物；配给增加引发物价上涨，价格管制诱发黑市套利。',
      critical_thinking: '战俘营封闭环境是否限制了长期资本积累机制的外部有效性？',
      other_text: '   \n\t',
      no_other_supplement: false,
    };
    expect(isPaperCompleted(threeKeyCoreOnly)).toBe(false);
    const detail = getNoteCompletionDetail(threeKeyCoreOnly);
    expect(detail.completedCount).toBe(3);
    expect(detail.keyCoreCompletedCount).toBe(3);
    expect(detail.isRead).toBe(false);
    expect(detail.missingKeys).toEqual([
      'basic_info',
      'research_question',
      'marginal_contribution',
      'other',
    ]);
    expect(formatMissingColumnsSummary(detail)).toBe(
      '3/7 栏已完成（已达标核心2项），还需任意再填 1 栏：基本信息、研究问题、边际贡献、其他'
    );

    // Satisfied via no_other_supplement=true -> reaches 4/7 (read)
    const viaToggle = { ...threeKeyCoreOnly, no_other_supplement: true };
    expect(isPaperCompleted(viaToggle)).toBe(true);
    expect(formatMissingColumnsSummary(getNoteCompletionDetail(viaToggle))).toBe(
      '4/7 栏已完成（已达标 · 已读）'
    );

    // Satisfied via other_text -> reaches 4/7 (read)
    const viaText = { ...threeKeyCoreOnly, other_text: '补充术语与课后延伸文献' };
    expect(isPaperCompleted(viaText)).toBe(true);
    expect(getNoteCompletionDetail(viaText).completedCount).toBe(4);

    // Full 7/7 completion summary
    const allSeven = makeFilledUserNotes({
      other_text: '补充术语与课后延伸文献',
      no_other_supplement: true,
    });
    expect(getNoteCompletionDetail(allSeven).completedCount).toBe(7);
    expect(formatMissingColumnsSummary(getNoteCompletionDetail(allSeven))).toBe('7/7 栏已完成（已读）');
  });

  it.each(CORE_NOTE_FIELD_KEYS)(
    'reverts to unread at the 4-column boundary when core column "%s" is cleared or whitespace-only',
    (clearedKey: CoreNoteFieldKey) => {
      const base = createEmptyUserNotes('2026-12-23T08:00:00.000Z');
      base.no_other_supplement = true;
      if (
        clearedKey === 'mechanism_or_identification' ||
        clearedKey === 'key_findings' ||
        clearedKey === 'critical_thinking'
      ) {
        const companionKey: CoreNoteFieldKey =
          clearedKey === 'key_findings' ? 'critical_thinking' : 'key_findings';
        base.basic_info = 'Radford (1945), Economica';
        base[clearedKey] = `Filled ${clearedKey}`;
        base[companionKey] = `Filled ${companionKey}`;
      } else {
        base[clearedKey] = `Filled ${clearedKey}`;
        base.mechanism_or_identification = '机制';
        base.key_findings = '结论';
      }

      const completed = withUpdatedCompletionTimestamp(base, '2026-12-23T10:00:00.000Z');
      expect(isPaperCompleted(completed)).toBe(true);
      expect(completed.first_completed_at).toBe('2026-12-23T10:00:00.000Z');

      const cleared = withUpdatedCompletionTimestamp(
        { ...completed, [clearedKey]: ' \t\n ' },
        '2026-12-23T10:05:00.000Z'
      );
      expect(isPaperCompleted(cleared)).toBe(false);
      expect(cleared.first_completed_at).toBeNull();
      const detail = getNoteCompletionDetail(cleared);
      expect(detail.completedCount).toBe(3);
      expect(detail.missingKeys).toContain(clearedKey);
      expect(detail.missingLabels).toContain(NOTE_FIELD_LABELS[clearedKey]);
    }
  );

  it('formats missing columns summary precisely for partial completions', () => {
    const notes = makeFilledUserNotes({
      key_findings: '',
      critical_thinking: '  ',
      no_other_supplement: true,
    });
    const detail = getNoteCompletionDetail(notes);
    expect(detail.completedCount).toBe(5);
    expect(detail.keyCoreCompletedCount).toBe(1);
    expect(detail.isRead).toBe(false);
    expect(formatMissingColumnsSummary(detail)).toBe(
      '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
    );
  });

  it('preserves first_completed_at on subsequent edits once completed', () => {
    const first = withUpdatedCompletionTimestamp(
      makeFilledUserNotes(),
      '2026-12-23T10:00:00.000Z'
    );
    const second = withUpdatedCompletionTimestamp(
      { ...first, other_text: '追加课程笔记' },
      '2026-12-23T11:30:00.000Z'
    );
    expect(second.first_completed_at).toBe('2026-12-23T10:00:00.000Z');
    expect(second.updated_at).toBe('2026-12-23T11:30:00.000Z');
  });
});

describe('M1 Acceptance: Anti-Spoiler & Open Questions (?) Preservation', () => {
  it('enforces anti-spoiler lock rules and auto-relocks cleared columns without disturbing others', () => {
    const notes = createEmptyUserNotes();
    notes.basic_info = '作者与背景';
    notes.research_question = '研究问题';

    // Null aiRef -> always false
    expect(canUnlockAiColumn(notes, null, 'basic_info')).toBe(false);

    const aiRef = createEmptyAiRefNotes('p001', 'deepseek-chat', {
      basic_info: 'AI 1',
      research_question: 'AI 2',
      key_findings: 'AI 5',
    });

    // User filled but not unlocked -> false
    expect(canUnlockAiColumn(notes, aiRef, 'basic_info')).toBe(false);

    // User empty even if flag true -> false
    aiRef.unlocked_fields.key_findings = true;
    expect(canUnlockAiColumn(notes, aiRef, 'key_findings')).toBe(false);

    // Unlock both filled fields
    aiRef.unlocked_fields.basic_info = true;
    aiRef.unlocked_fields.research_question = true;
    expect(canUnlockAiColumn(notes, aiRef, 'basic_info')).toBe(true);
    expect(canUnlockAiColumn(notes, aiRef, 'research_question')).toBe(true);

    // Clear basic_info -> basic_info relocks, research_question stays unlocked
    notes.basic_info = ' \n\t ';
    expect(canUnlockAiColumn(notes, aiRef, 'basic_info')).toBe(false);
    const reconciled = reconcileAiUnlockState(notes, aiRef);
    expect(reconciled.unlocked_fields.basic_info).toBe(false);
    expect(reconciled.unlocked_fields.key_findings).toBe(false);
    expect(reconciled.unlocked_fields.research_question).toBe(true);
  });

  it('syncs ? / ？ lines from critical_thinking and preserves resolved status across re-edits', () => {
    const q1 = '为什么非吸烟者也愿意接受香烟作为货币？';
    const q2 = 'How does supply shock affect price level?';
    const initial = syncOpenQuestionsFromCriticalThinking(
      `${q1}\n普通感想（无问号）\n${q2}`,
      [],
      '2026-12-23T09:00:00.000Z'
    );
    expect(initial).toHaveLength(2);
    expect(initial.every((q) => q.resolved === false)).toBe(true);

    // User checks resolved on q1
    const withResolved = initial.map((item, idx) =>
      idx === 0 ? { ...item, resolved: true } : item
    );

    // Re-edit notes: extra spaces in q1, duplicate line, new question, keep q2
    const reEdited = syncOpenQuestionsFromCriticalThinking(
      `  ${q1}  \n${q1}\n新增一条非疑问句。\n${q2}\n第三条盲区：样本外推是否成立?`,
      withResolved,
      '2026-12-23T10:30:00.000Z'
    );

    expect(reEdited).toHaveLength(3);
    expect(reEdited[0].id).toBe(initial[0].id);
    expect(reEdited[0].createdAt).toBe(initial[0].createdAt);
    expect(reEdited[0].resolved).toBe(true);

    expect(reEdited[1].id).toBe(initial[1].id);
    expect(reEdited[1].resolved).toBe(false);

    expect(reEdited[2].text).toContain('样本外推是否成立?');
    expect(reEdited[2].resolved).toBe(false);
    expect(reEdited[2].createdAt).toBe('2026-12-23T10:30:00.000Z');
  });
});

describe('M1 Acceptance: Session Format & Midnight Splitting', () => {
  it.each([
    ['00:00-00:00, 2026/12/23', true],
    ['20:15-20:42, 2026/12/23', true],
    ['23:59-23:59, 2026/12/31', true],
    ['09:00-10:30, 2024/02/29', true], // leap year
    ['20:42-20:15, 2026/12/23', false], // end < start
    ['00:01-00:00, 2026/12/23', false], // end < start
    ['9:00-10:00, 2026/12/23', false], // single-digit hour
    ['09:00-10:00, 2026-12-23', false], // hyphen date
    ['09:00-10:00,2026/12/23', false], // missing space after comma
    ['24:00-24:00, 2026/12/23', false], // hour out of range
    ['10:60-11:00, 2026/12/23', false], // minute out of range
    ['10:00-11:00, 2025/02/29', false], // invalid non-leap date
    ['10:00-11:00, 2026/04/31', false], // invalid April 31
    ['10:00-11:00, 2026/13/01', false], // invalid month
    [' 10:00-11:00, 2026/12/23 ', false], // surrounding whitespace
  ])('validates session format "%s" -> %s', (input, expected) => {
    expect(isValidReadingSessionFormat(input)).toBe(expected);
  });

  it('matches READING_SESSION_REGEX strictly and parses components accurately', () => {
    expect(READING_SESSION_REGEX.test('20:15-20:42, 2026/12/23')).toBe(true);
    const parsed = parseFormattedSessionComponents('20:15-20:42, 2026/12/23');
    expect(parsed).not.toBeNull();
    expect(parsed?.durationSeconds).toBe(27 * 60);
  });

  it('splits cross-midnight sessions (23:40 -> 00:15) and multi-day sessions accurately', () => {
    const start = new Date(2026, 11, 23, 23, 40, 0, 0);
    const end = new Date(2026, 11, 24, 0, 15, 0, 0);
    const records = buildAutoReadingSessions({ step: 4, start, end });

    expect(records).toHaveLength(2);
    expect(records[0].formatted).toBe('23:40-23:59, 2026/12/23');
    expect(records[0].duration_seconds).toBe(20 * 60);
    expect(records[1].formatted).toBe('00:00-00:15, 2026/12/24');
    expect(records[1].duration_seconds).toBe(15 * 60);
    records.forEach((r) => expect(isValidReadingSessionFormat(r.formatted)).toBe(true));

    const totalSec = records.reduce((acc, r) => acc + r.duration_seconds, 0);
    expect(totalSec).toBe(35 * 60);

    // Year boundary + multi-day split
    const multiStart = new Date(2026, 11, 31, 23, 50, 0, 0);
    const multiEnd = new Date(2027, 0, 2, 0, 10, 0, 0);
    const multiRecords = buildAutoReadingSessions({ step: 5, start: multiStart, end: multiEnd });
    expect(multiRecords).toHaveLength(3);
    expect(multiRecords.map((r) => r.formatted)).toEqual([
      '23:50-23:59, 2026/12/31',
      '00:00-23:59, 2027/01/01',
      '00:00-00:10, 2027/01/02',
    ]);
    const multiSec = multiRecords.reduce((acc, r) => acc + r.duration_seconds, 0);
    expect(multiSec).toBe(10 * 60 + 86400 + 10 * 60);

    expect(() =>
      buildAutoReadingSessions({
        step: 1,
        start: new Date(2026, 11, 23, 12, 0, 0, 0),
        end: new Date(2026, 11, 23, 11, 59, 0, 0),
      })
    ).toThrow();
  });

  it('recalculates start_iso, end_iso, duration_seconds on manual create/edit and rejects invalid ranges', () => {
    const manual = parseManualSessionString('14:05-15:20, 2026/12/23', 2);
    expect(manual.entry_mode).toBe('manual');
    expect(manual.duration_seconds).toBe(75 * 60);
    expect(
      new Date(manual.end_iso).getTime() - new Date(manual.start_iso).getTime()
    ).toBe(75 * 60 * 1000);

    const edited = updateManualSessionRecord(manual, '14:05-14:50, 2026/12/23', 5);
    expect(edited.id).toBe(manual.id);
    expect(edited.step).toBe(5);
    expect(edited.duration_seconds).toBe(45 * 60);
    expect(
      new Date(edited.end_iso).getTime() - new Date(edited.start_iso).getTime()
    ).toBe(45 * 60 * 1000);

    expect(() => parseManualSessionString('15:20-14:05, 2026/12/23', 1)).toThrow();
    expect(() => updateManualSessionRecord(manual, '2026/12/23 14:05-15:20')).toThrow();

    const sessFile = createEmptyPaperSessionsFile('p001');
    sessFile.sessions = [manual, edited];
    sessFile.step_durations_seconds = recalculateStepDurationsFromSessions(sessFile.sessions);
    expect(computeTotalSecondsFromSessions(sessFile)).toBe(120 * 60);
    expect(computeTotalMinutesFromSessions(sessFile)).toBe(120);
  });
});

describe('M1 Acceptance: Overview Three Circles, Filtering & Selection Fallbacks', () => {
  it('computes three circles and falls back to suggested_order === 1 when no paper has been opened', () => {
    expect(computeThreeCircleCounts([])).toEqual({ total: 0, read: 0, unread: 0 });
    expect(selectContinueReadingPaper([])).toBeNull();
    expect(selectCurrentUnreadMissingPaper([])).toBeNull();

    const allUnreadUnopened = [
      makeIndexItem({ paper_id: 'p002', suggested_order: 4 }),
      makeIndexItem({ paper_id: 'p009', suggested_order: 3 }),
      makeIndexItem({ paper_id: 'p001', suggested_order: 1 }),
      makeIndexItem({ paper_id: 'p004', suggested_order: 2 }),
    ];

    const counts = computeThreeCircleCounts(allUnreadUnopened);
    expect(counts).toEqual({ total: 4, read: 0, unread: 4 });
    expect(counts.total).toBe(counts.read + counts.unread);

    expect(selectContinueReadingPaper(allUnreadUnopened)?.paper_id).toBe('p001');
    expect(selectCurrentUnreadMissingPaper(allUnreadUnopened)?.paper_id).toBe('p001');
  });

  it('selects latest opened paper for continue-reading and latest opened unread (or lowest order fallback) for missing panel', () => {
    // Latest opened paper is READ, and unread papers were never opened ->
    // continue reading returns latest opened (p001), missing panel falls back to smallest unread order (p004, order=2)
    const readOpenedAndUnopenedUnread = [
      makeIndexItem({
        paper_id: 'p001',
        suggested_order: 1,
        is_read: true,
        last_opened_at: '2026-12-23T18:00:00.000Z',
      }),
      makeIndexItem({ paper_id: 'p002', suggested_order: 4, is_read: false, last_opened_at: null }),
      makeIndexItem({ paper_id: 'p004', suggested_order: 2, is_read: false, last_opened_at: null }),
    ];
    expect(selectContinueReadingPaper(readOpenedAndUnopenedUnread)?.paper_id).toBe('p001');
    expect(selectCurrentUnreadMissingPaper(readOpenedAndUnopenedUnread)?.paper_id).toBe('p004');

    // Now p002 (order 4) was opened earlier, p009 (order 3) opened more recently
    const withOpenedUnread = [
      ...readOpenedAndUnopenedUnread,
      makeIndexItem({
        paper_id: 'p009',
        suggested_order: 3,
        is_read: false,
        last_opened_at: '2026-12-23T17:30:00.000Z',
      }),
    ];
    expect(selectContinueReadingPaper(withOpenedUnread)?.paper_id).toBe('p001');
    expect(selectCurrentUnreadMissingPaper(withOpenedUnread)?.paper_id).toBe('p009');

    // All read -> missing paper is null
    const allRead = withOpenedUnread.map((item) => ({ ...item, is_read: true }));
    expect(computeThreeCircleCounts(allRead)).toEqual({ total: 4, read: 4, unread: 0 });
    expect(selectCurrentUnreadMissingPaper(allRead)).toBeNull();
  });

  it('filters library items by all/read/unread and search query, and tracks rolling 6-paper milestones', () => {
    const items = [
      makeIndexItem({
        paper_id: 'p001',
        title: 'The Economic Organisation of a P.O.W. Camp',
        chinese_title: '战俘营里的经济组织',
        author: 'R. A. Radford',
        year: 1945,
        tags: ['货币起源'],
        is_read: true,
      }),
      makeIndexItem({
        paper_id: 'p004',
        title: "The Market for 'Lemons'",
        chinese_title: '柠檬市场',
        author: 'George A. Akerlof',
        year: 1970,
        tags: ['信息不对称'],
        is_read: false,
      }),
    ];

    expect(filterLibraryItems(items, 'all')).toHaveLength(2);
    expect(filterLibraryItems(items, 'read').map((i) => i.paper_id)).toEqual(['p001']);
    expect(filterLibraryItems(items, 'unread').map((i) => i.paper_id)).toEqual(['p004']);
    expect(filterLibraryItems(items, 'all', 'akerlof').map((i) => i.paper_id)).toEqual(['p004']);
    expect(filterLibraryItems(items, 'unread', '1945')).toHaveLength(0);
    expect(filterLibraryItems(items, 'read', '战俘营').map((i) => i.paper_id)).toEqual(['p001']);

    const sixRead = Array.from({ length: 6 }, (_, i) =>
      makeIndexItem({ paper_id: `p00${i + 1}`, is_read: true })
    );
    const prog = getRollingMilestoneProgress(sixRead, new Set());
    expect(prog).toEqual({
      readCount: 6,
      archivedCount: 0,
      pendingCount: 6,
      nextMilestoneBatchIndex: 1,
      papersNeededForNextBatch: 0,
    });

    const progAfterBatch1 = getRollingMilestoneProgress(
      [...sixRead, makeIndexItem({ paper_id: 'p007', is_read: true })],
      new Set(sixRead.map((p) => p.paper_id))
    );
    expect(progAfterBatch1).toEqual({
      readCount: 7,
      archivedCount: 6,
      pendingCount: 1,
      nextMilestoneBatchIndex: null,
      papersNeededForNextBatch: 5,
    });
  });
});

describe('M1 Acceptance: Parsers, Slugs, Index Consistency & Extensions', () => {
  it('throws UnsupportedFormatStubError with explicit format hint for DOCX and EPUB', async () => {
    const docx = new DocxParserStub();
    const epub = new EpubParserStub();

    await expect(docx.parse(new Uint8Array([1, 2]), 'paper.docx')).rejects.toThrowError(
      /DOCX/
    );
    await expect(docx.parse(new Uint8Array([1, 2]), 'paper.docx')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );
    await expect(epub.parse(new Uint8Array([1, 2]), 'book.epub')).rejects.toThrowError(
      /EPUB/
    );
    await expect(epub.parse(new Uint8Array([1, 2]), 'book.epub')).rejects.toBeInstanceOf(
      UnsupportedFormatStubError
    );
  });

  it('decodes UTF-8 with BOM and normalizes CRLF in TextMarkdownParser', async () => {
    const parser = new TextMarkdownParser();
    const content = Buffer.from('第一行\r\n第二行', 'utf8');
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...content]);
    const decoded = decodeTextBuffer(withBom);
    expect(decoded.encoding).toBe('utf-8');
    expect(decoded.text).toBe('第一行\r\n第二行');

    const parsed = await parser.parse(withBom, 'notes.md');
    expect(parsed.sourceType).toBe('md');
    expect(parsed.fullText).toBe('第一行\n第二行');
    expect(parsed.hasTextLayer).toBe(true);
  });

  it('builds deterministic directory slugs and checks index consistency', () => {
    const slugEn = buildPaperDirSlug({
      title: 'The Economic Organisation of a P.O.W. Camp',
      author: 'R. A. Radford',
      year: 1945,
    });
    expect(buildPaperDirName('p001', slugEn)).toBe('p001_radford_1945_economic_organisation_p_o');

    const slugCn = buildPaperDirSlug({
      title: '“中国经济学”寻根',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
    });
    expect(buildPaperDirName('p011', slugCn)).toMatch(/^p011_1998_doc_[0-9a-f]{6}$/);

    const meta: PaperMeta = {
      paper_id: 'p001',
      dir_name: 'p001_test',
      preset_id: 1,
      title: 'Test',
      chinese_title: '测试',
      author: 'Author',
      year: 1945,
      journal: 'Economica',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'intuition',
      math_level: '零',
      math_level_score: 0,
      suggested_stage: '热身必读',
      suggested_order: 1,
      tags: [],
      reason: '',
      source_rel_path: null,
      source_type: 'none',
      current_step: 0,
      created_at: '2026-12-23T00:00:00.000Z',
      updated_at: '2026-12-23T00:00:00.000Z',
      last_opened_at: null,
    };
    const idx = buildLibraryIndexFromBundles([
      {
        meta,
        notes: createEmptyUserNotes('2026-12-23T00:00:00.000Z'),
        sessions: createEmptyPaperSessionsFile('p001', '2026-12-23T00:00:00.000Z'),
      },
    ]);
    expect(isLibraryIndexConsistent(idx, ['p001_test'])).toBe(true);
    expect(isLibraryIndexConsistent(idx, ['p001_test', 'p002_other'])).toBe(false);
    expect(isLibraryIndexConsistent(null, ['p001_test'])).toBe(false);

    // Also verify two-column reordering with footer
    const reordered = reorderPdfPageTextItems(
      [
        { str: 'Header Title', x: 120, y: 760, width: 360, height: 14 },
        { str: 'Right 1', x: 340, y: 680, width: 100, height: 12 },
        { str: 'Left 1', x: 60, y: 680, width: 100, height: 12 },
        { str: 'Right 2', x: 340, y: 650, width: 100, height: 12 },
        { str: 'Left 2', x: 60, y: 650, width: 100, height: 12 },
        { str: 'Page Footer 1', x: 120, y: 40, width: 360, height: 10 },
      ],
      612
    );
    expect(reordered).toBe('Header Title\nLeft 1\nLeft 2\nRight 1\nRight 2\nPage Footer 1');
  });

  it('sanitizes secrets/paths in FriendShareAdapter and rejects invalid payloads', async () => {
    const adapter = new LocalGuestAuthAdapter();
    expect(await adapter.signIn()).toMatchObject({ mode: 'local_guest', userId: 'local' });
    expect(await adapter.signOut()).toMatchObject({ mode: 'local_guest', userId: 'local' });

    const pkg = buildSanitizedPaperNotePackage({
      meta: {
        paper_id: 'p001',
        dir_name: 'p001_test',
        preset_id: null,
        title: 'Notes from D:\\private\\secret\\paper.pdf',
        chinese_title: '测试',
        author: 'Tester',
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
        tags: ['/home/bob/data'],
        reason: '',
        source_rel_path: null,
        source_type: 'none',
        current_step: 1,
        created_at: '',
        updated_at: '',
        last_opened_at: null,
      },
      notesUser: {
        ...makeFilledUserNotes(),
        other_text: 'Gemini key AIzaSyDummyKeyForTesting1234567890',
      },
      notesAiRef: null,
      sessions: createEmptyPaperSessionsFile('p001'),
      extractedText: null,
    });

    expect(pkg.paper.title).not.toContain('D:\\private');
    expect(pkg.paper.tags[0]).not.toContain('/home/bob');
    expect(pkg.notes_user.other_text).not.toContain('AIzaSyDummyKeyForTesting1234567890');

    const share = new DefaultFriendShareAdapter({} as StorageAdapter);
    await expect(share.importSharedPackage(null)).rejects.toThrow();
    await expect(share.importSharedPackage({})).rejects.toThrow();
    const imported = await share.importSharedPackage(pkg);
    expect(imported.paper.author).toBe('Tester');
  });
});
