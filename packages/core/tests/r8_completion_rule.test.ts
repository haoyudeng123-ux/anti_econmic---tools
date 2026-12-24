import { describe, expect, it } from 'vitest';
import {
  buildLibraryIndexFromBundles,
  buildLibraryIndexItem,
  computePeriodStats,
  createEmptyPaperSessionsFile,
  createEmptyUserNotes,
  formatMissingColumnsSummary,
  getNoteCompletionDetail,
  isLibraryIndexConsistent,
  isPaperCompleted,
  KEY_CORE_NOTE_FIELD_KEYS,
  LIBRARY_INDEX_SCHEMA_VERSION,
  selectEligibleRollingBatchPapers,
  withUpdatedCompletionTimestamp,
  type LibraryIndex,
  type PaperMeta,
} from '@anti-economic/core';

function makeMeta(paperId: string, updatedAt = '2026-12-20T10:00:00.000Z'): PaperMeta {
  return {
    paper_id: paperId,
    dir_name: `${paperId}_slug`,
    preset_id: null,
    title: `Paper ${paperId}`,
    chinese_title: `论文 ${paperId}`,
    author: 'Tester',
    year: 2026,
    journal: 'AER',
    nobel_laureate_work: false,
    nobel_year: null,
    is_jep_open_access: false,
    free_access_hint: '',
    tier: '',
    tier_code: 'custom',
    math_level: '低',
    math_level_score: 1,
    suggested_stage: '',
    suggested_order: null,
    tags: ['实证'],
    reason: '',
    source_rel_path: null,
    source_type: 'none',
    current_step: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: updatedAt,
    last_opened_at: null,
  };
}

describe('R8: 7-Column Read Completion Rule, Summary Guidance & Schema v2.0.0 Migration', () => {
  it('defines KEY_CORE_NOTE_FIELD_KEYS as items 4, 5, 6', () => {
    expect(KEY_CORE_NOTE_FIELD_KEYS).toEqual([
      'mechanism_or_identification',
      'key_findings',
      'critical_thinking',
    ]);
  });

  it('marks paper as READ when >= 4 columns are completed AND >= 2 of items 4/5/6 are completed', () => {
    // Case A: 1 non-key + 2 key-core + 7th no_other_supplement = 4/7 -> READ
    const caseA = createEmptyUserNotes();
    caseA.basic_info = 'Radford 1945';
    caseA.mechanism_or_identification = '香烟供给冲击';
    caseA.key_findings = '配给推高价格';
    caseA.no_other_supplement = true;
    expect(isPaperCompleted(caseA)).toBe(true);
    const detailA = getNoteCompletionDetail(caseA);
    expect(detailA.completedCount).toBe(4);
    expect(detailA.keyCoreCompletedCount).toBe(2);
    expect(detailA.keyCoreRequiredCount).toBe(2);
    expect(detailA.totalRequiredCount).toBe(4);
    expect(detailA.isRead).toBe(true);
    expect(detailA.missingKeyCoreKeys).toEqual(['critical_thinking']);
    expect(detailA.missingKeyCoreLabels).toEqual(['我的批判与疑问']);
    expect(formatMissingColumnsSummary(detailA)).toBe('4/7 栏已完成（已达标 · 已读）');

    // Case B: 3 key-core + 7th other_text = 4/7 -> READ
    const caseB = createEmptyUserNotes();
    caseB.mechanism_or_identification = '机制';
    caseB.key_findings = '结论';
    caseB.critical_thinking = '质疑？';
    caseB.other_text = '延伸笔记';
    expect(isPaperCompleted(caseB)).toBe(true);
    const detailB = getNoteCompletionDetail(caseB);
    expect(detailB.completedCount).toBe(4);
    expect(detailB.keyCoreCompletedCount).toBe(3);
    expect(detailB.missingKeyCoreKeys).toEqual([]);
    expect(formatMissingColumnsSummary(detailB)).toBe('4/7 栏已完成（已达标 · 已读）');

    // Case C: all 7 filled -> READ with full summary
    const caseC = {
      ...caseB,
      basic_info: '基本信息',
      research_question: '研究问题',
      marginal_contribution: '边际贡献',
    };
    const detailC = getNoteCompletionDetail(caseC);
    expect(detailC.completedCount).toBe(7);
    expect(detailC.isRead).toBe(true);
    expect(formatMissingColumnsSummary(detailC)).toBe('7/7 栏已完成（已读）');
  });

  it('marks paper as UNREAD when >= 4 columns are filled BUT < 2 of items 4/5/6 are filled', () => {
    // 1, 2, 3 + 7th = 4/7 with 0 key-core
    const zeroCore = createEmptyUserNotes();
    zeroCore.basic_info = '基本信息';
    zeroCore.research_question = '研究问题';
    zeroCore.marginal_contribution = '边际贡献';
    zeroCore.no_other_supplement = true;
    expect(isPaperCompleted(zeroCore)).toBe(false);
    const detailZero = getNoteCompletionDetail(zeroCore);
    expect(detailZero.completedCount).toBe(4);
    expect(detailZero.keyCoreCompletedCount).toBe(0);
    expect(detailZero.isRead).toBe(false);
    expect(formatMissingColumnsSummary(detailZero)).toBe(
      '4/7 栏已完成，还差第 4/5/6 核心栏至少 2 项（待补：核心机制/识别策略、核心结论、我的批判与疑问）'
    );

    // 1, 2, 3, 4 + 7th = 5/7 with only 1 key-core
    const oneCore = { ...zeroCore, mechanism_or_identification: '识别策略' };
    expect(isPaperCompleted(oneCore)).toBe(false);
    const detailOne = getNoteCompletionDetail(oneCore);
    expect(detailOne.completedCount).toBe(5);
    expect(detailOne.keyCoreCompletedCount).toBe(1);
    expect(detailOne.isRead).toBe(false);
    expect(formatMissingColumnsSummary(detailOne)).toBe(
      '5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）'
    );
  });

  it('marks paper as UNREAD when < 4 columns are filled even if all 3 key-core items are filled', () => {
    // 4, 5, 6 only = 3/7 with 3 key-core
    const threeKeyCore = createEmptyUserNotes();
    threeKeyCore.mechanism_or_identification = 'DID 识别';
    threeKeyCore.key_findings = '最低工资不显著降低就业';
    threeKeyCore.critical_thinking = '平行趋势是否成立？';
    expect(isPaperCompleted(threeKeyCore)).toBe(false);
    const detail = getNoteCompletionDetail(threeKeyCore);
    expect(detail.completedCount).toBe(3);
    expect(detail.keyCoreCompletedCount).toBe(3);
    expect(detail.isRead).toBe(false);
    expect(formatMissingColumnsSummary(detail)).toBe(
      '3/7 栏已完成（已达标核心2项），还需任意再填 1 栏：基本信息、研究问题、边际贡献、其他'
    );

    // 1 + 4 = 2/7 (<4 and <2 key-core)
    const twoTotalOneCore = createEmptyUserNotes();
    twoTotalOneCore.basic_info = '信息';
    twoTotalOneCore.key_findings = '结论';
    const detailTwo = getNoteCompletionDetail(twoTotalOneCore);
    expect(detailTwo.isRead).toBe(false);
    expect(formatMissingColumnsSummary(detailTwo)).toBe(
      '2/7 栏已完成（需≥4栏且含第4/5/6栏≥2项），还差：研究问题、边际贡献、核心机制/识别策略、我的批判与疑问、其他'
    );
  });

  it('supports legacy 5-field NoteCompletionDetail inputs in formatMissingColumnsSummary', () => {
    expect(
      formatMissingColumnsSummary({
        completedCount: 5,
        totalCount: 7,
        isRead: false,
        missingKeys: ['key_findings', 'critical_thinking'],
        missingLabels: ['核心结论', '我的批判与疑问'],
      })
    ).toBe('5/7 栏已完成，还差第 4/5/6 核心栏至少 1 项（待补：核心结论、我的批判与疑问）');

    expect(
      formatMissingColumnsSummary({
        completedCount: 3,
        totalCount: 7,
        isRead: false,
        missingKeys: ['basic_info', 'research_question', 'marginal_contribution', 'other'],
        missingLabels: ['基本信息', '研究问题', '边际贡献', '其他'],
      })
    ).toBe('3/7 栏已完成（已达标核心2项），还需任意再填 1 栏：基本信息、研究问题、边际贡献、其他');

    expect(
      formatMissingColumnsSummary({
        completedCount: 4,
        totalCount: 7,
        isRead: true,
        missingKeys: ['research_question', 'marginal_contribution', 'other'],
        missingLabels: ['研究问题', '边际贡献', '其他'],
      })
    ).toBe('4/7 栏已完成（已达标 · 已读）');
  });

  it('bumps LIBRARY_INDEX_SCHEMA_VERSION to 2.0.0 and triggers rebuild on legacy 1.0.0 index', () => {
    expect(LIBRARY_INDEX_SCHEMA_VERSION).toBe('2.0.0');

    const legacyIndex: LibraryIndex = {
      schema_version: '1.0.0',
      updated_at: '2026-12-20T00:00:00.000Z',
      papers: [
        buildLibraryIndexItem(
          makeMeta('p001'),
          createEmptyUserNotes('2026-12-20T00:00:00.000Z'),
          createEmptyPaperSessionsFile('p001')
        ),
      ],
    };
    expect(isLibraryIndexConsistent(legacyIndex, ['p001_slug'])).toBe(false);

    const v2Index = buildLibraryIndexFromBundles([
      {
        meta: makeMeta('p001'),
        notes: createEmptyUserNotes('2026-12-20T00:00:00.000Z'),
        sessions: createEmptyPaperSessionsFile('p001'),
      },
    ]);
    expect(v2Index.schema_version).toBe('2.0.0');
    expect(isLibraryIndexConsistent(v2Index, ['p001_slug'])).toBe(true);
  });

  it('backfills first_completed_at in buildLibraryIndexItem and syncs 6-paper rolling batch & period stats', () => {
    // Historical paper saved under old 7-col rule (first_completed_at was null, 5/7 with 2 key-core)
    const historicalBundles = Array.from({ length: 6 }, (_, idx) => {
      const pid = `p00${idx + 1}`;
      const notes = createEmptyUserNotes(`2026-12-22T10:0${idx}:00.000Z`);
      notes.basic_info = `Basic ${pid}`;
      notes.research_question = `RQ ${pid}`;
      notes.mechanism_or_identification = `Mech ${pid}`;
      notes.key_findings = `Findings ${pid}`;
      notes.no_other_supplement = true;
      notes.first_completed_at = null; // previously unread under old 7/7 rule!
      return {
        meta: makeMeta(pid, `2026-12-22T09:0${idx}:00.000Z`),
        notes,
        sessions: createEmptyPaperSessionsFile(pid, `2026-12-22T09:0${idx}:00.000Z`),
      };
    });

    // Also verify meta.updated_at fallback when notes.updated_at is empty
    const notesMissingUpdated = createEmptyUserNotes('');
    notesMissingUpdated.basic_info = 'B';
    notesMissingUpdated.mechanism_or_identification = 'M';
    notesMissingUpdated.key_findings = 'F';
    notesMissingUpdated.critical_thinking = 'C?';
    notesMissingUpdated.first_completed_at = null;
    const itemMetaFallback = buildLibraryIndexItem(
      makeMeta('p099', '2026-12-22T08:00:00.000Z'),
      notesMissingUpdated,
      createEmptyPaperSessionsFile('p099')
    );
    expect(itemMetaFallback.is_read).toBe(true);
    expect(itemMetaFallback.first_completed_at).toBe('2026-12-22T08:00:00.000Z');

    // Preserve explicit first_completed_at if already present
    const explicitNotes = withUpdatedCompletionTimestamp(
      historicalBundles[0]!.notes,
      '2026-12-23T15:00:00.000Z'
    );
    expect(explicitNotes.first_completed_at).toBe('2026-12-23T15:00:00.000Z');

    const rebuilt = buildLibraryIndexFromBundles(historicalBundles);
    expect(rebuilt.papers.every((p) => p.is_read && p.first_completed_at !== null)).toBe(true);

    // 6-paper rolling batch eligibility immediately unlocks Batch 1
    const selection = selectEligibleRollingBatchPapers(rebuilt.papers, []);
    expect(selection.readyBatch6).toHaveLength(6);
    expect(selection.nextBatchIndex).toBe(1);

    // Period stats counts all 6 backfilled papers
    const stats = computePeriodStats(
      rebuilt.papers.map((p) => ({
        paper_id: p.paper_id,
        title: p.title,
        tags: p.tags,
        is_read: p.is_read,
        first_completed_at: p.first_completed_at,
        total_minutes: p.total_minutes,
        sessions: [],
      })),
      'weekly',
      new Date('2026-12-22T12:00:00.000Z')
    );
    expect(stats.completedPapersCount).toBe(6);
  });
});
