import {
  CORE_NOTE_FIELD_KEYS,
  KEY_CORE_NOTE_FIELD_KEYS,
  NOTE_FIELD_LABELS,
  type AiRefNotes,
  type CoreNoteFieldKey,
  type NoteCompletionDetail,
  type NoteFieldKey,
  type OpenQuestionItem,
  type UserNotes,
} from '../types/index.js';

function createUniqueId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createEmptyUserNotes(nowIso: string = new Date().toISOString()): UserNotes {
  return {
    basic_info: '',
    research_question: '',
    marginal_contribution: '',
    mechanism_or_identification: '',
    key_findings: '',
    critical_thinking: '',
    other_text: '',
    no_other_supplement: false,
    open_questions: [],
    updated_at: nowIso,
    first_completed_at: null,
  };
}

export function createEmptyAiRefNotes(
  paperId: string,
  modelLabel = '',
  columns?: Partial<Record<CoreNoteFieldKey, string>>,
  nowIso: string = new Date().toISOString()
): AiRefNotes {
  return {
    paper_id: paperId,
    generated_at: nowIso,
    model_label: modelLabel,
    columns: {
      basic_info: columns?.basic_info ?? '',
      research_question: columns?.research_question ?? '',
      marginal_contribution: columns?.marginal_contribution ?? '',
      mechanism_or_identification: columns?.mechanism_or_identification ?? '',
      key_findings: columns?.key_findings ?? '',
      critical_thinking: columns?.critical_thinking ?? '',
    },
    unlocked_fields: {
      basic_info: false,
      research_question: false,
      marginal_contribution: false,
      mechanism_or_identification: false,
      key_findings: false,
      critical_thinking: false,
    },
  };
}

export const TOTAL_REQUIRED_NOTE_COUNT = 4;
export const KEY_CORE_REQUIRED_NOTE_COUNT = 2;

export function isPaperCompleted(notes: UserNotes): boolean {
  let completedCount = 0;
  for (const key of CORE_NOTE_FIELD_KEYS) {
    if (notes[key].trim().length > 0) {
      completedCount += 1;
    }
  }
  const seventhSatisfied =
    notes.other_text.trim().length > 0 || notes.no_other_supplement === true;
  if (seventhSatisfied) {
    completedCount += 1;
  }

  let keyCoreCompletedCount = 0;
  for (const key of KEY_CORE_NOTE_FIELD_KEYS) {
    if (notes[key].trim().length > 0) {
      keyCoreCompletedCount += 1;
    }
  }

  return (
    completedCount >= TOTAL_REQUIRED_NOTE_COUNT &&
    keyCoreCompletedCount >= KEY_CORE_REQUIRED_NOTE_COUNT
  );
}

export function getNoteCompletionDetail(notes: UserNotes): NoteCompletionDetail {
  const missingKeys: NoteFieldKey[] = [];
  const missingLabels: string[] = [];
  const missingKeyCoreKeys: CoreNoteFieldKey[] = [];
  const missingKeyCoreLabels: string[] = [];
  const keyCoreSet = new Set<CoreNoteFieldKey>(KEY_CORE_NOTE_FIELD_KEYS);

  let completedCount = 0;
  let keyCoreCompletedCount = 0;

  for (const key of CORE_NOTE_FIELD_KEYS) {
    if (notes[key].trim().length > 0) {
      completedCount += 1;
      if (keyCoreSet.has(key)) {
        keyCoreCompletedCount += 1;
      }
    } else {
      missingKeys.push(key);
      missingLabels.push(NOTE_FIELD_LABELS[key]);
      if (keyCoreSet.has(key)) {
        missingKeyCoreKeys.push(key);
        missingKeyCoreLabels.push(NOTE_FIELD_LABELS[key]);
      }
    }
  }

  const seventhSatisfied =
    notes.other_text.trim().length > 0 || notes.no_other_supplement === true;
  if (seventhSatisfied) {
    completedCount += 1;
  } else {
    missingKeys.push('other');
    missingLabels.push(NOTE_FIELD_LABELS.other);
  }

  const isRead =
    completedCount >= TOTAL_REQUIRED_NOTE_COUNT &&
    keyCoreCompletedCount >= KEY_CORE_REQUIRED_NOTE_COUNT;

  return {
    completedCount,
    totalCount: 7,
    isRead,
    missingKeys,
    missingLabels,
    keyCoreCompletedCount,
    keyCoreRequiredCount: KEY_CORE_REQUIRED_NOTE_COUNT,
    totalRequiredCount: TOTAL_REQUIRED_NOTE_COUNT,
    missingKeyCoreKeys,
    missingKeyCoreLabels,
  };
}

export function formatMissingColumnsSummary(detail: NoteCompletionDetail): string {
  if (detail.isRead) {
    if (detail.completedCount === 7) {
      return `7/7 栏已完成（已读）`;
    }
    return `${detail.completedCount}/7 栏已完成（已达标 · 已读）`;
  }

  const missingKeySet = new Set<NoteFieldKey>(detail.missingKeys);
  const derivedMissingKeyCoreKeys = KEY_CORE_NOTE_FIELD_KEYS.filter((k) =>
    missingKeySet.has(k)
  );
  const resolvedKeyCoreCompletedCount =
    detail.keyCoreCompletedCount ??
    KEY_CORE_NOTE_FIELD_KEYS.length - derivedMissingKeyCoreKeys.length;
  const resolvedMissingKeyCoreLabels =
    detail.missingKeyCoreLabels ??
    derivedMissingKeyCoreKeys.map((k) => NOTE_FIELD_LABELS[k]);

  if (
    detail.completedCount >= TOTAL_REQUIRED_NOTE_COUNT &&
    resolvedKeyCoreCompletedCount < KEY_CORE_REQUIRED_NOTE_COUNT
  ) {
    const neededCore = KEY_CORE_REQUIRED_NOTE_COUNT - resolvedKeyCoreCompletedCount;
    return `${detail.completedCount}/7 栏已完成，还差第 4/5/6 核心栏至少 ${neededCore} 项（待补：${resolvedMissingKeyCoreLabels.join('、')}）`;
  }

  if (
    detail.completedCount < TOTAL_REQUIRED_NOTE_COUNT &&
    resolvedKeyCoreCompletedCount >= KEY_CORE_REQUIRED_NOTE_COUNT
  ) {
    const neededTotal = TOTAL_REQUIRED_NOTE_COUNT - detail.completedCount;
    return `${detail.completedCount}/7 栏已完成（已达标核心2项），还需任意再填 ${neededTotal} 栏：${detail.missingLabels.join('、')}`;
  }

  return `${detail.completedCount}/7 栏已完成（需≥4栏且含第4/5/6栏≥2项），还差：${detail.missingLabels.join('、')}`;
}

export function withUpdatedCompletionTimestamp(
  notes: UserNotes,
  nowIso: string = new Date().toISOString()
): UserNotes {
  const completed = isPaperCompleted(notes);
  return {
    ...notes,
    updated_at: nowIso,
    first_completed_at: completed ? (notes.first_completed_at ?? nowIso) : null,
  };
}

export function canUnlockAiColumn(
  userNotes: UserNotes,
  aiRef: AiRefNotes | null,
  colKey: CoreNoteFieldKey
): boolean {
  if (!aiRef) return false;
  return userNotes[colKey].trim().length > 0 && aiRef.unlocked_fields[colKey] === true;
}

export function reconcileAiUnlockState(
  userNotes: UserNotes,
  aiRef: AiRefNotes
): AiRefNotes {
  const nextUnlocked: Record<CoreNoteFieldKey, boolean> = { ...aiRef.unlocked_fields };
  for (const key of CORE_NOTE_FIELD_KEYS) {
    if (userNotes[key].trim().length === 0) {
      nextUnlocked[key] = false;
    }
  }
  return {
    ...aiRef,
    unlocked_fields: nextUnlocked,
  };
}

export function normalizeQuestionText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export function syncOpenQuestionsFromCriticalThinking(
  criticalThinking: string,
  existingQuestions: OpenQuestionItem[],
  nowIso: string = new Date().toISOString(),
  idFactory: () => string = () => createUniqueId('q')
): OpenQuestionItem[] {
  const existingByNorm = new Map<string, OpenQuestionItem>();
  for (const item of existingQuestions) {
    const norm = normalizeQuestionText(item.text);
    if (norm.length > 0 && !existingByNorm.has(norm)) {
      existingByNorm.set(norm, item);
    }
  }

  const lines = criticalThinking.split(/\r?\n/);
  const result: OpenQuestionItem[] = [];
  const seenNorm = new Set<string>();

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const withoutUrls = trimmed.replace(/https?:\/\/\S+/gi, '');
    if (!withoutUrls.includes('?') && !withoutUrls.includes('？')) continue;

    const norm = normalizeQuestionText(trimmed);
    if (seenNorm.has(norm)) continue;
    seenNorm.add(norm);

    const existing = existingByNorm.get(norm);
    if (existing) {
      result.push({
        id: existing.id,
        text: trimmed,
        resolved: existing.resolved,
        createdAt: existing.createdAt,
      });
    } else {
      result.push({
        id: idFactory(),
        text: trimmed,
        resolved: false,
        createdAt: nowIso,
      });
    }
  }

  return result;
}
