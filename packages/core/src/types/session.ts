import type { ReadingStepNumber } from './paper.js';

export type SessionEntryMode = 'auto' | 'manual';

export interface ReadingSessionRecord {
  id: string;
  step: ReadingStepNumber;
  start_iso: string;
  end_iso: string;
  duration_seconds: number;
  formatted: string;
  entry_mode: SessionEntryMode;
}

export type StepDurationMap = Record<ReadingStepNumber, number>;

export interface PaperSessionsFile {
  paper_id: string;
  step_durations_seconds: StepDurationMap;
  sessions: ReadingSessionRecord[];
  updated_at: string;
}

export interface ReadingPlan {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  targetPapers: number;
  weeklyTargetMinutes: number;
  updatedAt: string;
}
