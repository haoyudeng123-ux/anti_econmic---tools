import type {
  PaperSessionsFile,
  ReadingSessionRecord,
  ReadingStepNumber,
  StepDurationMap,
} from '../types/index.js';

export const READING_SESSION_REGEX = /^\d{2}:\d{2}-\d{2}:\d{2}, \d{4}\/\d{2}\/\d{2}$/;

function createSessionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `sess_${globalThis.crypto.randomUUID()}`;
  }
  return `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDateSlash(date: Date): string {
  const year = date.getFullYear();
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  return `${year}/${month}/${day}`;
}

export function formatLocalTimeHM(date: Date): string {
  const hours = pad2(date.getHours());
  const minutes = pad2(date.getMinutes());
  return `${hours}:${minutes}`;
}

export function formatReadingSessionRange(start: Date, end: Date): string {
  return `${formatLocalTimeHM(start)}-${formatLocalTimeHM(end)}, ${formatLocalDateSlash(start)}`;
}

export interface ParsedFormattedSession {
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  year: number;
  month: number;
  day: number;
  startDate: Date;
  endDate: Date;
  durationSeconds: number;
}

export function parseFormattedSessionComponents(formatted: string): ParsedFormattedSession | null {
  if (!READING_SESSION_REGEX.test(formatted)) {
    return null;
  }

  const [timePart, datePart] = formatted.split(', ');
  const [startPart, endPart] = timePart.split('-');
  const [shStr, smStr] = startPart.split(':');
  const [ehStr, emStr] = endPart.split(':');
  const [yearStr, monthStr, dayStr] = datePart.split('/');

  const startHour = Number(shStr);
  const startMinute = Number(smStr);
  const endHour = Number(ehStr);
  const endMinute = Number(emStr);
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  if (
    startHour < 0 ||
    startHour > 23 ||
    endHour < 0 ||
    endHour > 23 ||
    startMinute < 0 ||
    startMinute > 59 ||
    endMinute < 0 ||
    endMinute > 59
  ) {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const startDate = new Date(year, month - 1, day, startHour, startMinute, 0, 0);
  if (
    startDate.getFullYear() !== year ||
    startDate.getMonth() !== month - 1 ||
    startDate.getDate() !== day
  ) {
    return null;
  }

  const endDate = new Date(year, month - 1, day, endHour, endMinute, 0, 0);
  const startTotalMinutes = startHour * 60 + startMinute;
  const endTotalMinutes = endHour * 60 + endMinute;
  if (endTotalMinutes < startTotalMinutes) {
    return null;
  }

  return {
    startHour,
    startMinute,
    endHour,
    endMinute,
    year,
    month,
    day,
    startDate,
    endDate,
    durationSeconds: (endTotalMinutes - startTotalMinutes) * 60,
  };
}

export function isValidReadingSessionFormat(formatted: string): boolean {
  return parseFormattedSessionComponents(formatted) !== null;
}

export function buildAutoReadingSessions(params: {
  step: ReadingStepNumber;
  start: Date;
  end: Date;
  idFactory?: () => string;
}): ReadingSessionRecord[] {
  const { step, start, end, idFactory = createSessionId } = params;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error('Invalid start or end Date for reading session');
  }
  if (end.getTime() < start.getTime()) {
    throw new Error('Reading session end time must be >= start time');
  }

  const records: ReadingSessionRecord[] = [];
  let cursor = new Date(start.getTime());

  while (formatLocalDateSlash(cursor) !== formatLocalDateSlash(end)) {
    const nextMidnight = new Date(
      cursor.getFullYear(),
      cursor.getMonth(),
      cursor.getDate() + 1,
      0,
      0,
      0,
      0
    );
    const segmentEnd = new Date(nextMidnight.getTime() - 1);
    const durationSeconds = Math.max(
      0,
      Math.round((nextMidnight.getTime() - cursor.getTime()) / 1000)
    );
    const formatted = `${formatLocalTimeHM(cursor)}-23:59, ${formatLocalDateSlash(cursor)}`;

    records.push({
      id: idFactory(),
      step,
      start_iso: cursor.toISOString(),
      end_iso: segmentEnd.toISOString(),
      duration_seconds: durationSeconds,
      formatted,
      entry_mode: 'auto',
    });

    cursor = nextMidnight;
  }

  if (records.length === 0 || end.getTime() > cursor.getTime()) {
    const finalDurationSeconds = Math.max(
      0,
      Math.round((end.getTime() - cursor.getTime()) / 1000)
    );
    const finalFormatted = `${formatLocalTimeHM(cursor)}-${formatLocalTimeHM(end)}, ${formatLocalDateSlash(end)}`;

    records.push({
      id: idFactory(),
      step,
      start_iso: cursor.toISOString(),
      end_iso: end.toISOString(),
      duration_seconds: finalDurationSeconds,
      formatted: finalFormatted,
      entry_mode: 'auto',
    });
  }

  return records;
}

export function parseManualSessionString(
  formatted: string,
  step: ReadingStepNumber,
  existingId?: string
): ReadingSessionRecord {
  const parsed = parseFormattedSessionComponents(formatted);
  if (!parsed) {
    throw new Error(
      `Invalid reading session format "${formatted}". Expected "HH:MM-HH:MM, YYYY/MM/DD" with end >= start.`
    );
  }

  return {
    id: existingId ?? createSessionId(),
    step,
    start_iso: parsed.startDate.toISOString(),
    end_iso: parsed.endDate.toISOString(),
    duration_seconds: parsed.durationSeconds,
    formatted,
    entry_mode: 'manual',
  };
}

export function updateManualSessionRecord(
  record: ReadingSessionRecord,
  newFormatted: string,
  newStep?: ReadingStepNumber
): ReadingSessionRecord {
  return parseManualSessionString(newFormatted, newStep ?? record.step, record.id);
}

export function createEmptyStepDurationMap(): StepDurationMap {
  return {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
  };
}

export function createEmptyPaperSessionsFile(
  paperId: string,
  nowIso: string = new Date().toISOString()
): PaperSessionsFile {
  return {
    paper_id: paperId,
    step_durations_seconds: createEmptyStepDurationMap(),
    sessions: [],
    updated_at: nowIso,
  };
}

export function recalculateStepDurationsFromSessions(
  sessions: ReadingSessionRecord[]
): StepDurationMap {
  const map = createEmptyStepDurationMap();
  for (const s of sessions) {
    map[s.step] = (map[s.step] ?? 0) + Math.max(0, Math.round(s.duration_seconds));
  }
  return map;
}

export function computeTotalSecondsFromSessions(sessionsFile: PaperSessionsFile): number {
  const fromSessions = sessionsFile.sessions.reduce(
    (sum, s) => sum + (Number.isFinite(s.duration_seconds) ? Math.max(0, s.duration_seconds) : 0),
    0
  );
  const fromSteps = Object.values(sessionsFile.step_durations_seconds).reduce(
    (sum, v) => sum + (Number.isFinite(v) ? Math.max(0, v) : 0),
    0
  );
  return Math.max(fromSessions, fromSteps);
}

export function computeTotalMinutesFromSessions(sessionsFile: PaperSessionsFile): number {
  return Math.round(computeTotalSecondsFromSessions(sessionsFile) / 60);
}
