import type { CoreNoteFieldKey } from './notes.js';
import type { ReadingStepNumber } from './paper.js';

export interface ReadingWorkflowStep {
  step: ReadingStepNumber;
  title: string;
  estimated_minutes_min: number;
  estimated_minutes_max: number;
  default_timer_minutes: number;
  tag: string;
  instructions: string[];
  goal: string;
}

export interface ReadingWorkflow {
  name: string;
  core_principle: string;
  total_estimated_minutes: string;
  steps: ReadingWorkflowStep[];
}

export interface NoteTemplateField {
  key: CoreNoteFieldKey;
  order: number;
  label: string;
  prompt: string;
  placeholder: string;
}

export interface NoteTemplate {
  name: string;
  recommended_length: string;
  highlight_tip: string;
  fields: NoteTemplateField[];
}

export interface PresetPaperItem {
  id: number;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  journal: string;
  nobel_laureate_work: boolean;
  nobel_year: number | null;
  is_jep_open_access: boolean;
  free_access_hint: string;
  tier: string;
  tier_code: string;
  math_level: string;
  math_level_score: number;
  suggested_stage: string;
  suggested_order: number;
  tags: string[];
  reason: string;
  status: string;
  completed: boolean;
  current_step: number;
  notes: Record<CoreNoteFieldKey, string>;
}

export interface InternationalPaperSource {
  name: string;
  url: string;
  access: string;
  highlights: string;
  freshman_friendly: boolean;
}

export interface ChinesePaperSource {
  name: string;
  url: string;
  access: string;
  highlights: string;
}

export interface LibraryDatabaseSource {
  name: string;
  description: string;
}

export interface PaperSourceCatalog {
  international_free: InternationalPaperSource[];
  chinese_official: ChinesePaperSource[];
  recommended_chinese_journals: string[];
  university_library_databases: LibraryDatabaseSource[];
  practical_tips: string[];
}

export interface FreshmanPitfall {
  title: string;
  description: string;
}

export interface DisciplineParadigmDimension {
  dimension: string;
  mainstream: string;
  reality: string;
}

export interface DisciplineParadigmReference {
  topic: string;
  dimensions: DisciplineParadigmDimension[];
  division_of_labor_explanation?: string;
}

export interface EconomicsPresetMeta {
  schema_version: string;
  project_name: string;
  target_audience: string;
  created_at: string;
  description: string;
}

export interface EconomicsPresetDataset {
  meta: EconomicsPresetMeta;
  reading_workflow: ReadingWorkflow;
  note_template: NoteTemplate;
  reading_list: PresetPaperItem[];
  paper_sources: PaperSourceCatalog;
  freshman_pitfalls: FreshmanPitfall[];
  discipline_paradigm_reference: DisciplineParadigmReference;
}
