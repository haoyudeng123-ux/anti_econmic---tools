import type { LibraryIndexItem } from '../types/index.js';

export type LibraryFilterMode = 'all' | 'read' | 'unread';

export interface ThreeCircleCounts {
  total: number;
  read: number;
  unread: number;
}

export function computeThreeCircleCounts(
  items: ReadonlyArray<Pick<LibraryIndexItem, 'is_read'>>
): ThreeCircleCounts {
  let read = 0;
  for (const item of items) {
    if (item.is_read) {
      read += 1;
    }
  }
  const total = items.length;
  return {
    total,
    read,
    unread: total - read,
  };
}

export function filterLibraryItems(
  items: readonly LibraryIndexItem[],
  filter: LibraryFilterMode,
  searchQuery = ''
): LibraryIndexItem[] {
  const q = searchQuery.trim().toLowerCase();

  return items.filter((item) => {
    if (filter === 'read' && !item.is_read) return false;
    if (filter === 'unread' && item.is_read) return false;

    if (!q) return true;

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

    return haystack.includes(q);
  });
}

function compareNullableDescIso(a: string | null, b: string | null): number {
  if (a && b) return b.localeCompare(a);
  if (a && !b) return -1;
  if (!a && b) return 1;
  return 0;
}

function compareSuggestedOrderAsc(a: LibraryIndexItem, b: LibraryIndexItem): number {
  const oa = a.suggested_order ?? Number.MAX_SAFE_INTEGER;
  const ob = b.suggested_order ?? Number.MAX_SAFE_INTEGER;
  if (oa !== ob) return oa - ob;
  return a.paper_id.localeCompare(b.paper_id);
}

/**
 * “继续上次精读”选篇规则：
 * 按 last_opened_at 降序选篇；初始均未打开时回退 suggested_order === 1（否则最小 suggested_order）。
 */
export function selectContinueReadingPaper(
  items: readonly LibraryIndexItem[]
): LibraryIndexItem | null {
  if (items.length === 0) return null;

  const opened = items.filter((p) => p.last_opened_at !== null);
  if (opened.length > 0) {
    const sorted = [...opened].sort((a, b) => {
      const cmp = compareNullableDescIso(a.last_opened_at, b.last_opened_at);
      return cmp !== 0 ? cmp : compareSuggestedOrderAsc(a, b);
    });
    return sorted[0] ?? null;
  }

  const orderOne = items.find((p) => p.suggested_order === 1);
  if (orderOne) return orderOne;

  const sortedByOrder = [...items].sort(compareSuggestedOrderAsc);
  return sortedByOrder[0] ?? null;
}

/**
 * “当前在读缺失栏目”选篇规则：
 * 优先选最近打开的未读文献（is_read === false 且 last_opened_at 降序）；
 * 初始或均无打开记录时回退至最小 suggested_order 的未读篇。
 */
export function selectCurrentUnreadMissingPaper(
  items: readonly LibraryIndexItem[]
): LibraryIndexItem | null {
  const unread = items.filter((p) => !p.is_read);
  if (unread.length === 0) return null;

  const openedUnread = unread.filter((p) => p.last_opened_at !== null);
  if (openedUnread.length > 0) {
    const sorted = [...openedUnread].sort((a, b) => {
      const cmp = compareNullableDescIso(a.last_opened_at, b.last_opened_at);
      return cmp !== 0 ? cmp : compareSuggestedOrderAsc(a, b);
    });
    return sorted[0] ?? null;
  }

  const sortedByOrder = [...unread].sort(compareSuggestedOrderAsc);
  return sortedByOrder[0] ?? null;
}

export interface RollingMilestoneProgress {
  readCount: number;
  archivedCount: number;
  pendingCount: number;
  nextMilestoneBatchIndex: number | null;
  papersNeededForNextBatch: number;
}

export function getRollingMilestoneProgress(
  items: readonly LibraryIndexItem[],
  archivedPaperIds: ReadonlySet<string>
): RollingMilestoneProgress {
  const readItems = items.filter((p) => p.is_read);
  const unarchivedRead = readItems.filter((p) => !archivedPaperIds.has(p.paper_id));
  const pendingCount = unarchivedRead.length;
  const completedBatches = Math.floor(archivedPaperIds.size / 6);

  return {
    readCount: readItems.length,
    archivedCount: archivedPaperIds.size,
    pendingCount,
    nextMilestoneBatchIndex: pendingCount >= 6 ? completedBatches + 1 : null,
    papersNeededForNextBatch: pendingCount >= 6 ? 0 : 6 - pendingCount,
  };
}
