export type CoreNoteFieldKey =
  | 'basic_info'
  | 'research_question'
  | 'marginal_contribution'
  | 'mechanism_or_identification'
  | 'key_findings'
  | 'critical_thinking';

export type NoteFieldKey = CoreNoteFieldKey | 'other';

export const CORE_NOTE_FIELD_KEYS: readonly CoreNoteFieldKey[] = [
  'basic_info',
  'research_question',
  'marginal_contribution',
  'mechanism_or_identification',
  'key_findings',
  'critical_thinking',
] as const;

export const KEY_CORE_NOTE_FIELD_KEYS = [
  'mechanism_or_identification',
  'key_findings',
  'critical_thinking',
] as const;

export const ALL_NOTE_FIELD_KEYS: readonly NoteFieldKey[] = [
  ...CORE_NOTE_FIELD_KEYS,
  'other',
] as const;

export const NOTE_FIELD_LABELS: Record<NoteFieldKey, string> = {
  basic_info: '基本信息',
  research_question: '研究问题',
  marginal_contribution: '边际贡献',
  mechanism_or_identification: '核心机制/识别策略',
  key_findings: '核心结论',
  critical_thinking: '我的批判与疑问',
  other: '其他',
};

export interface OpenQuestionItem {
  id: string;
  text: string;
  resolved: boolean;
  createdAt: string;
}

export interface UserNotes {
  basic_info: string;
  research_question: string;
  marginal_contribution: string;
  mechanism_or_identification: string;
  key_findings: string;
  critical_thinking: string;
  other_text: string;
  no_other_supplement: boolean;
  open_questions: OpenQuestionItem[];
  updated_at: string;
  first_completed_at: string | null;
}

export interface NoteCompletionDetail {
  completedCount: number;
  totalCount: 7;
  isRead: boolean;
  missingKeys: NoteFieldKey[];
  missingLabels: string[];
  keyCoreCompletedCount?: number;
  keyCoreRequiredCount?: number;
  totalRequiredCount?: number;
  missingKeyCoreKeys?: CoreNoteFieldKey[];
  missingKeyCoreLabels?: string[];
}

export interface AiRefNotes {
  paper_id: string;
  generated_at: string;
  model_label: string;
  columns: Record<CoreNoteFieldKey, string>;
  unlocked_fields: Record<CoreNoteFieldKey, boolean>;
}
