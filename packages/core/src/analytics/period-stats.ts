import type { ReadingSessionRecord, ReportPeriodType } from '../types/index.js';

export interface PaperAnalyticsInput {
  paper_id: string;
  title: string;
  chinese_title?: string;
  tags: string[];
  is_read: boolean;
  first_completed_at: string | null;
  total_minutes?: number;
  sessions: ReadingSessionRecord[];
}

export type TimeOfDaySlotId =
  | 'morning_early'
  | 'morning'
  | 'afternoon'
  | 'evening'
  | 'late_night';

export interface TimeOfDayHabitBucket {
  slot: TimeOfDaySlotId;
  label: string;
  seconds: number;
  minutes: number;
  sessionsCount: number;
  percentage: number;
}

export interface PeriodTrendBucket {
  key: string;
  label: string;
  seconds: number;
  minutes: number;
  sessionsCount: number;
}

export interface TagDistributionItem {
  tag: string;
  seconds: number;
  minutes: number;
  paperCount: number;
}

export interface PeriodStatsSummary {
  periodType: ReportPeriodType;
  periodKey: string;
  startDateStr: string;
  endDateStr: string;
  totalSeconds: number;
  totalMinutes: number;
  sessionsCount: number;
  activePaperIds: string[];
  completedPaperIds: string[];
  completedPapersCount: number;
  averageMinutesPerCompletedPaper: number;
  trendBuckets: PeriodTrendBucket[];
  timeOfDayHabits: TimeOfDayHabitBucket[];
  preferredTimeSlot: TimeOfDayHabitBucket | null;
  tagDistribution: TagDistributionItem[];
}

const TIME_SLOTS: ReadonlyArray<{ id: TimeOfDaySlotId; label: string }> = [
  { id: 'morning_early', label: '清晨 (06:00-09:00)' },
  { id: 'morning', label: '上午 (09:00-12:00)' },
  { id: 'afternoon', label: '下午 (12:00-18:00)' },
  { id: 'evening', label: '晚间 (18:00-22:00)' },
  { id: 'late_night', label: '深夜 (22:00-06:00)' },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toLocalDateKey(year: number, month: number, day: number): string {
  return `${year}/${pad2(month)}/${pad2(day)}`;
}

function getTimeSlotId(hour: number): TimeOfDaySlotId {
  if (hour >= 6 && hour < 9) return 'morning_early';
  if (hour >= 9 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 22) return 'evening';
  return 'late_night';
}

function extractSessionLocalParts(session: ReadingSessionRecord): {
  year: number;
  month: number;
  day: number;
  startHour: number;
  dateKey: string;
  monthKey: string;
} | null {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2}), (\d{4})\/(\d{2})\/(\d{2})$/.exec(
    session.formatted.trim()
  );
  if (match) {
    const startHour = Number(match[1]);
    const startMin = Number(match[2]);
    const year = Number(match[5]);
    const month = Number(match[6]);
    const day = Number(match[7]);
    const testDate = new Date(year, month - 1, day);
    if (
      startHour >= 0 &&
      startHour <= 23 &&
      startMin >= 0 &&
      startMin <= 59 &&
      testDate.getFullYear() === year &&
      testDate.getMonth() === month - 1 &&
      testDate.getDate() === day
    ) {
      return {
        year,
        month,
        day,
        startHour,
        dateKey: toLocalDateKey(year, month, day),
        monthKey: `${year}-${pad2(month)}`,
      };
    }
  }

  const parsed = new Date(session.start_iso);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getFullYear();
  const month = parsed.getMonth() + 1;
  const day = parsed.getDate();
  return {
    year,
    month,
    day,
    startHour: parsed.getHours(),
    dateKey: toLocalDateKey(year, month, day),
    monthKey: `${year}-${pad2(month)}`,
  };
}

function getIsoWeekKeyAndMonday(date: Date): { weekKey: string; monday: Date; sunday: Date } {
  // Compute local Monday..Sunday containing `date`
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayOfWeek = local.getDay(); // 0=Sun..6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(local.getFullYear(), local.getMonth(), local.getDate() + diffToMonday);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);

  // ISO week number calculation
  const thursday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3);
  const firstJan = new Date(thursday.getFullYear(), 0, 1);
  const dayOffset = Math.round((thursday.getTime() - firstJan.getTime()) / 86_400_000);
  const weekNum = Math.floor(dayOffset / 7) + 1;
  const weekKey = `${thursday.getFullYear()}-W${pad2(weekNum)}`;

  return { weekKey, monday, sunday };
}

function getPeriodBounds(
  periodType: ReportPeriodType,
  referenceDate: Date
): {
  periodKey: string;
  startDate: Date;
  endDate: Date;
  buckets: Array<{ key: string; label: string }>;
} {
  if (periodType === 'weekly') {
    const { weekKey, monday, sunday } = getIsoWeekKeyAndMonday(referenceDate);
    const weekdayLabels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const buckets: Array<{ key: string; label: string }> = [];
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      buckets.push({
        key: toLocalDateKey(d.getFullYear(), d.getMonth() + 1, d.getDate()),
        label: `${weekdayLabels[i]} (${pad2(d.getMonth() + 1)}/${pad2(d.getDate())})`,
      });
    }
    return {
      periodKey: weekKey,
      startDate: monday,
      endDate: new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate(), 23, 59, 59, 999),
      buckets,
    };
  }

  if (periodType === 'monthly') {
    const year = referenceDate.getFullYear();
    const month = referenceDate.getMonth() + 1;
    const daysInMonth = new Date(year, month, 0).getDate();
    const buckets: Array<{ key: string; label: string }> = [];
    for (let day = 1; day <= daysInMonth; day += 1) {
      buckets.push({
        key: toLocalDateKey(year, month, day),
        label: `${pad2(month)}/${pad2(day)}`,
      });
    }
    return {
      periodKey: `${year}-${pad2(month)}`,
      startDate: new Date(year, month - 1, 1, 0, 0, 0, 0),
      endDate: new Date(year, month - 1, daysInMonth, 23, 59, 59, 999),
      buckets,
    };
  }

  // yearly
  const year = referenceDate.getFullYear();
  const buckets: Array<{ key: string; label: string }> = [];
  for (let m = 1; m <= 12; m += 1) {
    buckets.push({
      key: `${year}-${pad2(m)}`,
      label: `${m}月`,
    });
  }
  return {
    periodKey: `${year}`,
    startDate: new Date(year, 0, 1, 0, 0, 0, 0),
    endDate: new Date(year, 11, 31, 23, 59, 59, 999),
    buckets,
  };
}

export function computePeriodStats(
  papers: readonly PaperAnalyticsInput[],
  periodType: ReportPeriodType,
  referenceDate: Date = new Date()
): PeriodStatsSummary {
  const { periodKey, startDate, endDate, buckets } = getPeriodBounds(periodType, referenceDate);
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();

  const bucketMap = new Map<string, PeriodTrendBucket>();
  for (const b of buckets) {
    bucketMap.set(b.key, {
      key: b.key,
      label: b.label,
      seconds: 0,
      minutes: 0,
      sessionsCount: 0,
    });
  }

  const slotMap = new Map<TimeOfDaySlotId, { seconds: number; sessionsCount: number }>();
  for (const slot of TIME_SLOTS) {
    slotMap.set(slot.id, { seconds: 0, sessionsCount: 0 });
  }

  const tagSecondsMap = new Map<string, { seconds: number; paperIds: Set<string> }>();
  const activePaperIdSet = new Set<string>();
  const completedPaperIdSet = new Set<string>();
  let totalSeconds = 0;
  let sessionsCount = 0;
  let completedTotalMinutesSum = 0;

  for (const paper of papers) {
    let paperPeriodSeconds = 0;
    let paperTotalSecondsAllTime = 0;

    for (const session of paper.sessions) {
      const secs = Math.max(0, Math.round(session.duration_seconds));
      paperTotalSecondsAllTime += secs;

      const localParts = extractSessionLocalParts(session);
      if (!localParts) continue;

      const localDayMs = new Date(
        localParts.year,
        localParts.month - 1,
        localParts.day,
        12,
        0,
        0,
        0
      ).getTime();

      if (localDayMs < startMs || localDayMs > endMs) {
        continue;
      }

      totalSeconds += secs;
      paperPeriodSeconds += secs;
      sessionsCount += 1;
      activePaperIdSet.add(paper.paper_id);

      const bucketKey = periodType === 'yearly' ? localParts.monthKey : localParts.dateKey;
      const bucket = bucketMap.get(bucketKey);
      if (bucket) {
        bucket.seconds += secs;
        bucket.sessionsCount += 1;
      }

      const slotId = getTimeSlotId(localParts.startHour);
      const slotStats = slotMap.get(slotId)!;
      slotStats.seconds += secs;
      slotStats.sessionsCount += 1;
    }

    let isCompletedInPeriod = false;
    if (paper.is_read && paper.first_completed_at) {
      const completedMs = Date.parse(paper.first_completed_at);
      if (Number.isFinite(completedMs) && completedMs >= startMs && completedMs <= endMs) {
        isCompletedInPeriod = true;
        completedPaperIdSet.add(paper.paper_id);
        const paperMinutes =
          typeof paper.total_minutes === 'number' && paper.total_minutes > 0
            ? paper.total_minutes
            : Math.round(paperTotalSecondsAllTime / 60);
        completedTotalMinutesSum += paperMinutes;
      }
    }

    if (paperPeriodSeconds > 0 || isCompletedInPeriod) {
      const uniquePaperTags = new Set(paper.tags.map((t) => t.trim()).filter(Boolean));
      for (const tag of uniquePaperTags) {
        const entry = tagSecondsMap.get(tag) ?? { seconds: 0, paperIds: new Set<string>() };
        entry.seconds += paperPeriodSeconds;
        entry.paperIds.add(paper.paper_id);
        tagSecondsMap.set(tag, entry);
      }
    }
  }

  const trendBuckets = Array.from(bucketMap.values()).map((b) => ({
    ...b,
    minutes: Math.round(b.seconds / 60),
  }));

  const timeOfDayHabits: TimeOfDayHabitBucket[] = TIME_SLOTS.map((slot) => {
    const stat = slotMap.get(slot.id)!;
    return {
      slot: slot.id,
      label: slot.label,
      seconds: stat.seconds,
      minutes: Math.round(stat.seconds / 60),
      sessionsCount: stat.sessionsCount,
      percentage:
        totalSeconds > 0 ? Math.round((stat.seconds / totalSeconds) * 1000) / 10 : 0,
    };
  });

  const preferredTimeSlot =
    totalSeconds > 0
      ? [...timeOfDayHabits].sort((a, b) => b.seconds - a.seconds)[0] ?? null
      : null;

  const tagDistribution: TagDistributionItem[] = Array.from(tagSecondsMap.entries())
    .map(([tag, info]) => ({
      tag,
      seconds: info.seconds,
      minutes: Math.round(info.seconds / 60),
      paperCount: info.paperIds.size,
    }))
    .sort((a, b) => {
      if (b.seconds !== a.seconds) return b.seconds - a.seconds;
      if (b.paperCount !== a.paperCount) return b.paperCount - a.paperCount;
      return a.tag.localeCompare(b.tag);
    });

  const completedPapersCount = completedPaperIdSet.size;

  return {
    periodType,
    periodKey,
    startDateStr: toLocalDateKey(
      startDate.getFullYear(),
      startDate.getMonth() + 1,
      startDate.getDate()
    ),
    endDateStr: toLocalDateKey(endDate.getFullYear(), endDate.getMonth() + 1, endDate.getDate()),
    totalSeconds,
    totalMinutes: Math.round(totalSeconds / 60),
    sessionsCount,
    activePaperIds: Array.from(activePaperIdSet),
    completedPaperIds: Array.from(completedPaperIdSet),
    completedPapersCount,
    averageMinutesPerCompletedPaper:
      completedPapersCount > 0 ? Math.round(completedTotalMinutesSum / completedPapersCount) : 0,
    trendBuckets,
    timeOfDayHabits,
    preferredTimeSlot,
    tagDistribution,
  };
}
