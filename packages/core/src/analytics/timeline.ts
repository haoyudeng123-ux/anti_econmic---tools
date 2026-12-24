import type { LibraryIndexItem } from '../types/index.js';

export type TimelineSortBy = 'completed_at' | 'opened_at' | 'year';
export type TimelineSortOrder = 'asc' | 'desc';

export interface TimelineFilterOptions {
  tags?: string[];
  onlyRead?: boolean;
  searchQuery?: string;
  sortBy?: TimelineSortBy;
  sortOrder?: TimelineSortOrder;
}

export interface TimelineEntry {
  paper_id: string;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  journal: string;
  tags: string[];
  is_read: boolean;
  first_completed_at: string | null;
  last_opened_at: string | null;
  total_minutes: number;
  unresolved_questions_count: number;
  sort_timestamp: string | null;
}

export interface TagCountItem {
  tag: string;
  count: number;
}

function getSortTimestamp(item: LibraryIndexItem, sortBy: TimelineSortBy): string | null {
  if (sortBy === 'completed_at') {
    return item.first_completed_at ?? item.last_opened_at ?? null;
  }
  if (sortBy === 'opened_at') {
    return item.last_opened_at ?? item.first_completed_at ?? null;
  }
  return `${String(item.year).padStart(4, '0')}-01-01T00:00:00.000Z`;
}

export function extractAvailableTags(
  items: readonly Pick<LibraryIndexItem, 'tags'>[]
): TagCountItem[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const rawTag of item.tags) {
      const tag = rawTag.trim();
      if (!tag) continue;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.tag.localeCompare(b.tag)));
}

export function buildKnowledgeTimeline(
  items: readonly LibraryIndexItem[],
  options: TimelineFilterOptions = {}
): TimelineEntry[] {
  const {
    tags = [],
    onlyRead = false,
    searchQuery = '',
    sortBy = 'completed_at',
    sortOrder = 'asc',
  } = options;

  const normalizedTagFilters = tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
  const query = searchQuery.trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (onlyRead && !item.is_read) return false;

    if (normalizedTagFilters.length > 0) {
      const itemTagsLower = item.tags.map((t) => t.trim().toLowerCase());
      const hasAnyTag = normalizedTagFilters.some((t) => itemTagsLower.includes(t));
      if (!hasAnyTag) return false;
    }

    if (query) {
      const haystack = [
        item.title,
        item.chinese_title,
        item.author,
        item.journal,
        String(item.year),
        ...item.tags,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  const entries: TimelineEntry[] = filtered.map((item) => ({
    paper_id: item.paper_id,
    title: item.title,
    chinese_title: item.chinese_title,
    author: item.author,
    year: item.year,
    journal: item.journal,
    tags: [...item.tags],
    is_read: item.is_read,
    first_completed_at: item.first_completed_at,
    last_opened_at: item.last_opened_at,
    total_minutes: item.total_minutes,
    unresolved_questions_count: item.unresolved_questions_count,
    sort_timestamp: getSortTimestamp(item, sortBy),
  }));

  entries.sort((a, b) => {
    if (sortBy === 'year') {
      const diff = sortOrder === 'asc' ? a.year - b.year : b.year - a.year;
      return diff !== 0 ? diff : a.paper_id.localeCompare(b.paper_id);
    }

    const primaryA = sortBy === 'completed_at' ? a.first_completed_at : a.last_opened_at;
    const primaryB = sortBy === 'completed_at' ? b.first_completed_at : b.last_opened_at;

    // Items with primary timestamp always come before items without one
    if (primaryA && !primaryB) return -1;
    if (!primaryA && primaryB) return 1;

    if (primaryA && primaryB) {
      const ta = Date.parse(primaryA);
      const tb = Date.parse(primaryB);
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
        return sortOrder === 'asc' ? ta - tb : tb - ta;
      }
      const cmp =
        sortOrder === 'asc'
          ? primaryA.localeCompare(primaryB)
          : primaryB.localeCompare(primaryA);
      if (cmp !== 0) return cmp;
    }

    // Fallback tie-breaker: year / paper_id
    return a.paper_id.localeCompare(b.paper_id);
  });

  return entries;
}
