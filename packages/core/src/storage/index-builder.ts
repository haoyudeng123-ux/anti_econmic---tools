import { getNoteCompletionDetail } from '../domain/notes.js';
import { computeTotalMinutesFromSessions } from '../domain/reading-sessions.js';
import type {
  LibraryIndex,
  LibraryIndexItem,
  PaperMeta,
  PaperSessionsFile,
  UserNotes,
} from '../types/index.js';

export const LIBRARY_INDEX_SCHEMA_VERSION = '2.0.0';

export function buildLibraryIndexItem(
  meta: PaperMeta,
  notes: UserNotes,
  sessions: PaperSessionsFile
): LibraryIndexItem {
  const detail = getNoteCompletionDetail(notes);
  const unresolvedCount = notes.open_questions.filter((q) => !q.resolved).length;
  const firstCompletedAt = detail.isRead
    ? notes.first_completed_at || notes.updated_at || meta.updated_at || null
    : null;

  return {
    paper_id: meta.paper_id,
    dir_name: meta.dir_name,
    preset_id: meta.preset_id,
    title: meta.title,
    chinese_title: meta.chinese_title,
    author: meta.author,
    year: meta.year,
    journal: meta.journal,
    tags: [...meta.tags],
    tier_code: meta.tier_code,
    suggested_order: meta.suggested_order,
    current_step: meta.current_step,
    is_read: detail.isRead,
    completed_count: detail.completedCount,
    missing_keys: detail.missingKeys,
    missing_labels: detail.missingLabels,
    total_minutes: computeTotalMinutesFromSessions(sessions),
    open_questions_count: notes.open_questions.length,
    unresolved_questions_count: unresolvedCount,
    has_source: meta.source_rel_path !== null && meta.source_type !== 'none',
    source_type: meta.source_type,
    last_opened_at: meta.last_opened_at,
    first_completed_at: firstCompletedAt,
    updated_at: meta.updated_at > notes.updated_at ? meta.updated_at : notes.updated_at,
  };
}

export function sortLibraryIndexItems(items: readonly LibraryIndexItem[]): LibraryIndexItem[] {
  return [...items].sort((a, b) => {
    const oa = a.suggested_order ?? Number.MAX_SAFE_INTEGER;
    const ob = b.suggested_order ?? Number.MAX_SAFE_INTEGER;
    if (oa !== ob) return oa - ob;
    return a.paper_id.localeCompare(b.paper_id);
  });
}

export function buildLibraryIndexFromBundles(
  bundles: ReadonlyArray<{
    meta: PaperMeta;
    notes: UserNotes;
    sessions: PaperSessionsFile;
  }>,
  updatedAt: string = new Date().toISOString()
): LibraryIndex {
  const items = bundles.map((b) => buildLibraryIndexItem(b.meta, b.notes, b.sessions));
  return {
    schema_version: LIBRARY_INDEX_SCHEMA_VERSION,
    updated_at: updatedAt,
    papers: sortLibraryIndexItems(items),
  };
}

export function isLibraryIndexConsistent(
  index: LibraryIndex | null,
  actualPaperDirNames: readonly string[]
): boolean {
  if (!index || !Array.isArray(index.papers)) return false;
  if (index.schema_version !== LIBRARY_INDEX_SCHEMA_VERSION) return false;
  if (index.papers.length !== actualPaperDirNames.length) return false;
  const indexedDirs = new Set(index.papers.map((p) => p.dir_name));
  if (indexedDirs.size !== actualPaperDirNames.length) return false;
  return actualPaperDirNames.every((dir) => indexedDirs.has(dir));
}
