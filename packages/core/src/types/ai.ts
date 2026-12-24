import type { CoreNoteFieldKey } from './notes.js';

export type AiProviderId = 'gemini' | 'openai_compatible' | 'anthropic' | 'ollama';

export type AiTaskType =
  | 'selection_translate'
  | 'paragraph_translate'
  | 'single_paper_feedback'
  | 'rolling_batch'
  | 'knowledge_clusters'
  | 'period_review'
  | 'page_vision_parse';

export interface AiImageAttachment {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  base64: string;
}

export interface GlossaryEntry {
  term_en: string;
  term_zh: string;
  note?: string;
  domain?: string;
}

export interface AiCacheEntry {
  key: string;
  taskType: AiTaskType;
  value: unknown;
  modelId: string;
  createdAt: string;
  lastAccessedAt: string;
}

export interface AiCacheFile {
  schema_version: '1.0.0';
  max_entries: number;
  entries: AiCacheEntry[];
  updated_at: string;
}

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens?: number;
  reasoningTokens?: number;
}

export interface AiSessionUsageSummary {
  requestCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  reasoningTokens: number;
  lastModel?: string;
  lastUpdatedAt?: string;
}

export interface AiProviderConfig {
  id: string;
  provider: AiProviderId;
  label: string;
  baseUrl: string;
  model: string;
  apiKeyRef?: string;
  temperature?: number;
  maxTokens?: number;
}

export interface AiHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface AiHttpResponse {
  status: number;
  bodyText: string;
}

export interface AiTransport {
  request(req: AiHttpRequest, signal?: AbortSignal): Promise<AiHttpResponse>;
}

export interface RollingBatchPaperInput {
  paper_id: string;
  title: string;
  author: string;
  year: number;
  tags: string[];
  notes_user: Record<CoreNoteFieldKey | 'other_text', string>;
  ai_ref_summary?: string;
  total_minutes: number;
}

export interface RollingCarryOverSummary {
  batch_index: number;
  cumulative_read_count: number;
  all_included_paper_ids: string[];
  topic_counts: Record<string, number>;
  methodology_profile: string[];
  unresolved_questions_focus: string[];
  recommended_titles_history: string[];
  paper_one_line_fingerprints: Array<{ paper_id: string; line: string }>;
  evolution_narrative: string;
}

export interface RollingRecommendationItem {
  title: string;
  reason: string;
  suggested_source_name: string;
  search_url: string;
  author?: string;
  year?: number;
  tags?: string[];
}

export interface RollingBatchReport {
  batch_index: number;
  paper_range: [number, number];
  included_paper_ids: string[];
  created_at: string;
  markdown_report: string;
  recommendations: RollingRecommendationItem[];
  carry_over_summary: RollingCarryOverSummary;
}

export interface KnowledgeCluster {
  cluster_id: string;
  name: string;
  methodology_or_subfield: string;
  paper_ids: string[];
  commonalities: string[];
  divergences: string[];
  synthesis: string;
}

export interface KnowledgeClustersSnapshot {
  generated_at: string;
  model_label: string;
  clusters: KnowledgeCluster[];
}

export type ReportPeriodType = 'weekly' | 'monthly' | 'yearly';

export interface PeriodReport {
  period_type: ReportPeriodType;
  period_key: string;
  generated_at: string;
  model_label: string;
  total_minutes: number;
  completed_papers: number;
  markdown_commentary: string;
}
