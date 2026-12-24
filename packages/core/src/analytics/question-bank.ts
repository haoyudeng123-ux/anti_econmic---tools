import type { OpenQuestionItem } from '../types/index.js';

export interface PaperQuestionSource {
  paper_id: string;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  tags: string[];
  open_questions: OpenQuestionItem[];
}

export type QuestionResolutionFilter = 'all' | 'unresolved' | 'resolved';

export interface QuestionBankFilterOptions {
  status?: QuestionResolutionFilter;
  paperId?: string;
  searchQuery?: string;
}

export interface AggregatedQuestionEntry {
  paper_id: string;
  paper_title: string;
  paper_chinese_title: string;
  author: string;
  year: number;
  tags: string[];
  question: OpenQuestionItem;
}

export interface PaperGroupedQuestions {
  paper_id: string;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  tags: string[];
  totalCount: number;
  unresolvedCount: number;
  resolvedCount: number;
  questions: OpenQuestionItem[];
}

export interface QuestionBankSummary {
  totalCount: number;
  unresolvedCount: number;
  resolvedCount: number;
  papersWithQuestionsCount: number;
}

function matchesQuestionFilter(
  paper: PaperQuestionSource,
  q: OpenQuestionItem,
  options: QuestionBankFilterOptions
): boolean {
  const { status = 'all', paperId, searchQuery = '' } = options;

  if (paperId && paper.paper_id !== paperId) return false;
  if (status === 'unresolved' && q.resolved) return false;
  if (status === 'resolved' && !q.resolved) return false;

  const query = searchQuery.trim().toLowerCase();
  if (query) {
    const haystack = [
      q.text,
      paper.title,
      paper.chinese_title,
      paper.author,
      ...paper.tags,
    ]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(query)) return false;
  }

  return true;
}

export function aggregateQuestionBank(
  papers: readonly PaperQuestionSource[],
  options: QuestionBankFilterOptions = {}
): AggregatedQuestionEntry[] {
  const entries: AggregatedQuestionEntry[] = [];

  for (const paper of papers) {
    for (const q of paper.open_questions) {
      if (!matchesQuestionFilter(paper, q, options)) continue;
      entries.push({
        paper_id: paper.paper_id,
        paper_title: paper.title,
        paper_chinese_title: paper.chinese_title,
        author: paper.author,
        year: paper.year,
        tags: [...paper.tags],
        question: { ...q },
      });
    }
  }

  entries.sort((a, b) => {
    if (a.question.resolved !== b.question.resolved) {
      return a.question.resolved ? 1 : -1;
    }
    return b.question.createdAt.localeCompare(a.question.createdAt);
  });

  return entries;
}

export function groupQuestionsByPaper(
  papers: readonly PaperQuestionSource[],
  options: QuestionBankFilterOptions = {}
): PaperGroupedQuestions[] {
  const groups: PaperGroupedQuestions[] = [];

  for (const paper of papers) {
    const matched = paper.open_questions.filter((q) => matchesQuestionFilter(paper, q, options));
    if (matched.length === 0) continue;

    let unresolvedCount = 0;
    let resolvedCount = 0;
    for (const q of matched) {
      if (q.resolved) resolvedCount += 1;
      else unresolvedCount += 1;
    }

    groups.push({
      paper_id: paper.paper_id,
      title: paper.title,
      chinese_title: paper.chinese_title,
      author: paper.author,
      year: paper.year,
      tags: [...paper.tags],
      totalCount: matched.length,
      unresolvedCount,
      resolvedCount,
      questions: matched.map((q) => ({ ...q })),
    });
  }

  groups.sort((a, b) => {
    if (b.unresolvedCount !== a.unresolvedCount) {
      return b.unresolvedCount - a.unresolvedCount;
    }
    return b.totalCount - a.totalCount;
  });

  return groups;
}

export function summarizeQuestionBank(
  papers: readonly PaperQuestionSource[]
): QuestionBankSummary {
  let totalCount = 0;
  let unresolvedCount = 0;
  let resolvedCount = 0;
  let papersWithQuestionsCount = 0;

  for (const paper of papers) {
    if (paper.open_questions.length > 0) {
      papersWithQuestionsCount += 1;
    }
    for (const q of paper.open_questions) {
      totalCount += 1;
      if (q.resolved) resolvedCount += 1;
      else unresolvedCount += 1;
    }
  }

  return {
    totalCount,
    unresolvedCount,
    resolvedCount,
    papersWithQuestionsCount,
  };
}
