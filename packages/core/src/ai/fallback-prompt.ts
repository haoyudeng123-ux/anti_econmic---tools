import type {
  AiRefNotes,
  GlossaryEntry,
  KnowledgeClustersSnapshot,
  PaperSourceCatalog,
  PeriodReport,
  RollingBatchPaperInput,
  RollingBatchReport,
} from '../types/index.js';
import {
  buildKnowledgeClustersPrompt,
  parseKnowledgeClustersResponse,
  type KnowledgeClusterPaperInput,
} from './knowledge-clusters.js';
import {
  buildPeriodReviewPrompt,
  parsePeriodReviewResponse,
  type PeriodReviewInput,
} from './period-review.js';
import { buildRollingPrompt, parseRollingBatchResponse } from './rolling-batch.js';
import {
  buildSinglePaperFeedbackPrompt,
  parseSinglePaperFeedbackResponse,
  type SinglePaperFeedbackInput,
} from './single-paper-feedback.js';

export type FallbackPromptTask =
  | {
      kind: 'single_paper_feedback';
      input: SinglePaperFeedbackInput;
    }
  | {
      kind: 'rolling_batch';
      params: {
        prevReport: RollingBatchReport | null;
        batch6Papers: RollingBatchPaperInput[];
        officialSources: PaperSourceCatalog;
      };
    }
  | {
      kind: 'knowledge_clusters';
      papers: KnowledgeClusterPaperInput[];
    }
  | {
      kind: 'period_review';
      input: PeriodReviewInput;
    };

export interface FallbackClipboardPrompt {
  kind: FallbackPromptTask['kind'];
  title: string;
  instructions: string;
  systemPrompt: string;
  userPrompt: string;
  combinedPrompt: string;
}

export function buildFallbackClipboardPrompt(
  task: FallbackPromptTask,
  options?: { glossary?: readonly GlossaryEntry[] }
): FallbackClipboardPrompt {
  let title = '';
  let prompt: { systemPrompt: string; userPrompt: string };

  switch (task.kind) {
    case 'single_paper_feedback': {
      title = `单篇 6 栏 AI 参照反馈提示词：${task.input.paper.chinese_title || task.input.paper.title}`;
      prompt = buildSinglePaperFeedbackPrompt({
        ...task.input,
        glossary: options?.glossary ?? task.input.glossary,
      });
      break;
    }
    case 'rolling_batch': {
      const nextIdx = task.params.prevReport ? task.params.prevReport.batch_index + 1 : 1;
      title = `第 ${nextIdx} 期滚动 6 篇分析提示词`;
      prompt = buildRollingPrompt({
        ...task.params,
        glossary: options?.glossary,
      });
      break;
    }
    case 'knowledge_clusters': {
      title = `知识连线 AI 主题簇分析提示词（${task.papers.length} 篇）`;
      prompt = buildKnowledgeClustersPrompt(task.papers, options?.glossary);
      break;
    }
    case 'period_review': {
      title = `周期成长客观点评提示词（${task.input.period_key}）`;
      prompt = buildPeriodReviewPrompt({
        ...task.input,
        glossary: options?.glossary ?? task.input.glossary,
      });
      break;
    }
  }

  const combinedPrompt = [
    '【系统角色与输出格式要求】',
    prompt.systemPrompt,
    '',
    '【分析任务输入】',
    prompt.userPrompt,
  ].join('\n');

  return {
    kind: task.kind,
    title,
    instructions:
      '未配置应用内 API 或处于离线模式时，可复制下方完整提示词发送给外部工具，并将返回的 JSON 粘贴回填至解析框。',
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    combinedPrompt,
  };
}

export function parseFallbackSinglePaperFeedback(
  rawText: string,
  paperId: string,
  modelLabel = '手动粘贴回填'
): AiRefNotes {
  return parseSinglePaperFeedbackResponse(rawText, {
    paper_id: paperId,
    model_label: modelLabel,
  });
}

export function parseFallbackRollingBatchReport(
  rawText: string,
  params: {
    prevReport: RollingBatchReport | null;
    batch6Papers: RollingBatchPaperInput[];
    officialSources: PaperSourceCatalog;
    createdAt?: string;
  }
): RollingBatchReport {
  return parseRollingBatchResponse(rawText, params);
}

export function parseFallbackKnowledgeClusters(
  rawText: string,
  validPaperIds?: ReadonlySet<string>,
  modelLabel = '手动粘贴回填'
): KnowledgeClustersSnapshot {
  return parseKnowledgeClustersResponse(rawText, {
    model_label: modelLabel,
    validPaperIds,
  });
}

export function parseFallbackPeriodReview(
  rawText: string,
  input: PeriodReviewInput,
  modelLabel = '手动粘贴回填'
): PeriodReport {
  return parsePeriodReviewResponse(rawText, {
    period_type: input.period_type,
    period_key: input.period_key,
    total_minutes: input.total_minutes,
    completed_papers: input.completed_papers,
    model_label: modelLabel,
  });
}
