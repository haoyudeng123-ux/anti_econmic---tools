import { computeTotalMinutesFromSessions } from '../domain/reading-sessions.js';
import type { PaperBundle } from '../storage/adapter.js';
import type { StorageAdapter } from '../storage/adapter.js';
import type {
  FriendShareAdapter,
  SanitizedPaperNotePackage,
} from '../types/index.js';

export const SHARE_PACKAGE_SCHEMA_VERSION = '1.0.0';

export function sanitizeShareText(input: string): string {
  return input
    // Redact Windows absolute paths (both backslash and forward-slash forms)
    .replace(/[A-Za-z]:[\\/](?:[^\s"'`<>|*?\\/]+[\\/])*[^\s"'`<>|*?]*/g, '[REDACTED_PATH]')
    // Redact POSIX user/home paths
    .replace(/\/(?:Users|home|var|tmp|mnt|Volumes)\/[^\s"'`<>]+/g, '[REDACTED_PATH]')
    // Redact common API key / bearer token patterns
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, 'Bearer [REDACTED_KEY]');
}

export function buildSanitizedPaperNotePackage(
  bundle: PaperBundle,
  exportedAt: string = new Date().toISOString()
): SanitizedPaperNotePackage {
  const { meta, notesUser, sessions } = bundle;
  return {
    schema_version: SHARE_PACKAGE_SCHEMA_VERSION,
    exported_at: exportedAt,
    paper: {
      title: sanitizeShareText(meta.title),
      chinese_title: sanitizeShareText(meta.chinese_title),
      author: sanitizeShareText(meta.author),
      year: meta.year,
      journal: sanitizeShareText(meta.journal),
      tags: meta.tags.map(sanitizeShareText),
    },
    notes_user: {
      basic_info: sanitizeShareText(notesUser.basic_info),
      research_question: sanitizeShareText(notesUser.research_question),
      marginal_contribution: sanitizeShareText(notesUser.marginal_contribution),
      mechanism_or_identification: sanitizeShareText(notesUser.mechanism_or_identification),
      key_findings: sanitizeShareText(notesUser.key_findings),
      critical_thinking: sanitizeShareText(notesUser.critical_thinking),
      other_text: sanitizeShareText(notesUser.other_text),
      no_other_supplement: notesUser.no_other_supplement,
      open_questions: notesUser.open_questions.map((q) => ({
        id: q.id,
        text: sanitizeShareText(q.text),
        resolved: q.resolved,
        createdAt: q.createdAt,
      })),
    },
    total_minutes: computeTotalMinutesFromSessions(sessions),
  };
}

export class DefaultFriendShareAdapter implements FriendShareAdapter {
  constructor(private readonly storage: StorageAdapter) {}

  async exportSanitizedPaperNotePackage(
    paperId: string
  ): Promise<SanitizedPaperNotePackage> {
    const bundle = await this.storage.getPaperBundle(paperId);
    return buildSanitizedPaperNotePackage(bundle);
  }

  async importSharedPackage(payload: unknown): Promise<SanitizedPaperNotePackage> {
    if (!payload || typeof payload !== 'object') {
      throw new Error('共享笔记包格式无效：必须为 JSON 对象');
    }
    const raw = payload as Record<string, unknown>;
    if (!raw.paper || typeof raw.paper !== 'object') {
      throw new Error('共享笔记包缺少 paper 字段');
    }
    if (!raw.notes_user || typeof raw.notes_user !== 'object') {
      throw new Error('共享笔记包缺少 notes_user 字段');
    }

    const p = raw.paper as Record<string, unknown>;
    const n = raw.notes_user as Record<string, unknown>;

    const str = (v: unknown): string =>
      typeof v === 'string' ? sanitizeShareText(v) : '';

    const rawQuestions = Array.isArray(n.open_questions) ? n.open_questions : [];
    const openQuestions = rawQuestions
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item, idx) => ({
        id: typeof item.id === 'string' ? item.id : `shared_q_${idx + 1}`,
        text: str(item.text),
        resolved: Boolean(item.resolved),
        createdAt:
          typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      }));

    return {
      schema_version:
        typeof raw.schema_version === 'string'
          ? raw.schema_version
          : SHARE_PACKAGE_SCHEMA_VERSION,
      exported_at:
        typeof raw.exported_at === 'string' ? raw.exported_at : new Date().toISOString(),
      paper: {
        title: str(p.title),
        chinese_title: str(p.chinese_title),
        author: str(p.author),
        year: typeof p.year === 'number' ? p.year : 0,
        journal: str(p.journal),
        tags: Array.isArray(p.tags)
          ? p.tags.filter((t): t is string => typeof t === 'string').map(sanitizeShareText)
          : [],
      },
      notes_user: {
        basic_info: str(n.basic_info),
        research_question: str(n.research_question),
        marginal_contribution: str(n.marginal_contribution),
        mechanism_or_identification: str(n.mechanism_or_identification),
        key_findings: str(n.key_findings),
        critical_thinking: str(n.critical_thinking),
        other_text: str(n.other_text),
        no_other_supplement: Boolean(n.no_other_supplement),
        open_questions: openQuestions,
      },
      total_minutes: typeof raw.total_minutes === 'number' ? raw.total_minutes : 0,
    };
  }
}
