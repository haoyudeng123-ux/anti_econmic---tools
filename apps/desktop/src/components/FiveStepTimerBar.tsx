import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAutoReadingSessions,
  computeTotalMinutesFromSessions,
  formatLocalDateSlash,
  formatLocalTimeHM,
  parseManualSessionString,
  updateManualSessionRecord,
  type PaperMeta,
  type PaperSessionsFile,
  type ReadingSessionRecord,
  type ReadingStepNumber,
  type ReadingWorkflow,
} from '@anti-economic/core';
import { getDesktopApi } from '../services/desktop-api.js';

export interface FiveStepTimerBarProps {
  meta: PaperMeta;
  sessionsFile: PaperSessionsFile;
  readingWorkflow: ReadingWorkflow;
  onMetaUpdated: (meta: PaperMeta) => void;
  onSessionsUpdated: (sessionsFile: PaperSessionsFile) => void;
  onStepSelected?: (step: ReadingStepNumber) => void;
  onRefreshState: () => Promise<void>;
  extraBeforeQuitFlushRef?: React.MutableRefObject<(() => Promise<unknown>) | null>;
  isActive?: boolean;
}

interface ActiveTimerRun {
  paperId: string;
  step: ReadingStepNumber;
  startMs: number;
}

function formatMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatMinutesCompact(seconds: number): string {
  if (seconds <= 0) return '0m';
  const mins = Math.round(seconds / 60);
  return mins > 0 ? `${mins}m` : `${seconds}s`;
}

function buildDefaultManualSessionInput(): string {
  const now = new Date();
  const start = new Date(now.getTime() - 15 * 60 * 1000);
  return `${formatLocalTimeHM(start)}-${formatLocalTimeHM(now)}, ${formatLocalDateSlash(now)}`;
}

export const FiveStepTimerBar: React.FC<FiveStepTimerBarProps> = React.memo(({
  meta,
  sessionsFile,
  readingWorkflow,
  onMetaUpdated,
  onSessionsUpdated,
  onStepSelected,
  onRefreshState,
  extraBeforeQuitFlushRef,
  isActive = true,
}) => {
  const api = getDesktopApi();
  const initialStep: ReadingStepNumber =
    meta.current_step >= 1 && meta.current_step <= 5
      ? (meta.current_step as ReadingStepNumber)
      : 1;

  const [activeStep, setActiveStep] = useState<ReadingStepNumber>(initialStep);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    const found = readingWorkflow.steps.find((s) => s.step === initialStep);
    return (found?.default_timer_minutes ?? 5) * 60;
  });
  const [isRunning, setIsRunning] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [timerNotice, setTimerNotice] = useState<string | null>(null);

  // Manual session add/edit state
  const [manualInput, setManualInput] = useState(buildDefaultManualSessionInput);
  const manualInputDirtyRef = useRef(false);
  const [manualStep, setManualStep] = useState<ReadingStepNumber>(initialStep);
  const [manualError, setManualError] = useState<string | null>(null);

  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingFormatted, setEditingFormatted] = useState('');
  const [editingStep, setEditingStep] = useState<ReadingStepNumber>(1);
  const [editError, setEditError] = useState<string | null>(null);

  // Refs for race-free flush on unmount / paper switch / before-quit
  const activeRunRef = useRef<ActiveTimerRun | null>(null);
  const flushingRef = useRef(false);
  const flushingPromiseRef = useRef<Promise<PaperSessionsFile> | null>(null);
  const mountedRef = useRef(true);
  const currentPaperIdRef = useRef<string>(meta.paper_id);
  const countdownEndMsRef = useRef<number>(0);
  const remainingSecondsRef = useRef<number>(remainingSeconds);
  remainingSecondsRef.current = remainingSeconds;
  const onSessionsUpdatedRef = useRef(onSessionsUpdated);
  const onRefreshStateRef = useRef(onRefreshState);

  onSessionsUpdatedRef.current = onSessionsUpdated;
  onRefreshStateRef.current = onRefreshState;

  const getStepConfig = useCallback(
    (step: ReadingStepNumber) =>
      readingWorkflow.steps.find((s) => s.step === step) ?? readingWorkflow.steps[0]!,
    [readingWorkflow.steps]
  );

  const flushActiveSession = useCallback(
    async (reason: 'stop' | 'pause' | 'step-switch' | 'paper-switch' | 'unmount' | 'before-quit') => {
      if (flushingRef.current && flushingPromiseRef.current) {
        await flushingPromiseRef.current.catch(() => undefined);
      }

      const run = activeRunRef.current;
      if (!run) return;

      activeRunRef.current = null;
      if (
        mountedRef.current &&
        currentPaperIdRef.current === run.paperId &&
        reason !== 'unmount' &&
        reason !== 'before-quit'
      ) {
        setIsRunning(false);
      }

      const endMs = Math.max(run.startMs, Date.now());
      const records = buildAutoReadingSessions({
        step: run.step,
        start: new Date(run.startMs),
        end: new Date(endMs),
      });

      flushingRef.current = true;
      let updated: PaperSessionsFile;
      const appendPromise = api.appendReadingSessions(run.paperId, records);
      flushingPromiseRef.current = appendPromise;
      try {
        updated = await appendPromise;
      } catch (err) {
        if (
          mountedRef.current &&
          currentPaperIdRef.current === run.paperId &&
          reason !== 'unmount' &&
          reason !== 'before-quit' &&
          reason !== 'paper-switch'
        ) {
          setTimerNotice(err instanceof Error ? err.message : String(err));
        }
        return;
      } finally {
        if (flushingPromiseRef.current === appendPromise) {
          flushingPromiseRef.current = null;
        }
        flushingRef.current = false;
      }

      const isSameActivePaper =
        mountedRef.current &&
        currentPaperIdRef.current === run.paperId &&
        reason !== 'unmount' &&
        reason !== 'before-quit' &&
        reason !== 'paper-switch';

      if (isSameActivePaper) {
        onSessionsUpdatedRef.current(updated);
        setTimerNotice(`已记录第 ${run.step} 步时段：${records.map((r) => r.formatted).join(' / ')}`);
        try {
          await onRefreshStateRef.current();
        } catch {
          // Non-fatal state refresh failure
        }
      } else {
        // Best-effort refresh on background flush (paper-switch / unmount / before-quit)
        void onRefreshStateRef.current().catch(() => undefined);
      }
    },
    [api]
  );

  // Reset timer state when switching papers, flushing previous paper's active run first
  const prevPaperIdRef = useRef<string>(meta.paper_id);
  useEffect(() => {
    currentPaperIdRef.current = meta.paper_id;
    const switchedPaper = prevPaperIdRef.current !== meta.paper_id;
    if (switchedPaper) {
      void flushActiveSession('paper-switch');
      prevPaperIdRef.current = meta.paper_id;
    }

    const nextStep: ReadingStepNumber =
      meta.current_step >= 1 && meta.current_step <= 5
        ? (meta.current_step as ReadingStepNumber)
        : 1;

    if (switchedPaper) {
      setActiveStep(nextStep);
      setManualStep(nextStep);
      setRemainingSeconds(getStepConfig(nextStep).default_timer_minutes * 60);
      setIsRunning(false);
      setTimerNotice(null);
      setEditingSessionId(null);
    } else if (!activeRunRef.current) {
      // Only sync external meta.current_step when idle; never clobber an active timer run
      setActiveStep((curr) => {
        if (curr === nextStep) return curr;
        setManualStep(nextStep);
        setRemainingSeconds(getStepConfig(nextStep).default_timer_minutes * 60);
        return nextStep;
      });
    }
  }, [meta.paper_id, meta.current_step, getStepConfig, flushActiveSession]);

  // Drift-free countdown while running (stops interval at 0 while keeping active session alive)
  useEffect(() => {
    if (!isRunning) return;
    if (remainingSecondsRef.current <= 0) return;
    countdownEndMsRef.current = Date.now() + remainingSecondsRef.current * 1000;
    const id = window.setInterval(() => {
      const nextRemaining = Math.max(0, Math.ceil((countdownEndMsRef.current - Date.now()) / 1000));
      setRemainingSeconds(nextRemaining);
      if (nextRemaining <= 0) {
        window.clearInterval(id);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  // Flush active timer when Workbench is hidden via AppShell keep-alive
  const prevIsActiveRef = useRef<boolean>(isActive);
  useEffect(() => {
    if (prevIsActiveRef.current && !isActive) {
      void flushActiveSession('pause');
    }
    prevIsActiveRef.current = isActive;
  }, [isActive, flushActiveSession]);

  // Register Electron before-quit flush & unmount flush
  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe =
      typeof api.onBeforeQuitFlush === 'function'
        ? api.onBeforeQuitFlush(async () => {
            await Promise.allSettled([
              flushActiveSession('before-quit'),
              extraBeforeQuitFlushRef?.current ? extraBeforeQuitFlushRef.current() : Promise.resolve(),
            ]);
          })
        : () => undefined;

    return () => {
      mountedRef.current = false;
      unsubscribe();
      void flushActiveSession('unmount');
    };
  }, [api, flushActiveSession, extraBeforeQuitFlushRef]);

  const handleStart = () => {
    if (isRunning) return;
    setTimerNotice(null);
    activeRunRef.current = {
      paperId: meta.paper_id,
      step: activeStep,
      startMs: Date.now(),
    };
    countdownEndMsRef.current = Date.now() + remainingSecondsRef.current * 1000;
    setIsRunning(true);
  };

  const handlePause = async () => {
    if (!isRunning) return;
    await flushActiveSession('pause');
  };

  const handleStopAndRecord = async () => {
    if (!activeRunRef.current) {
      // Reset countdown to current step default if idle
      setRemainingSeconds(getStepConfig(activeStep).default_timer_minutes * 60);
      return;
    }
    await flushActiveSession('stop');
    setRemainingSeconds(getStepConfig(activeStep).default_timer_minutes * 60);
  };

  const handleSelectStep = async (step: ReadingStepNumber) => {
    if (step === activeStep) {
      onStepSelected?.(step);
      return;
    }
    if (activeRunRef.current && activeRunRef.current.step !== step) {
      await flushActiveSession('step-switch');
    }
    setActiveStep(step);
    setManualStep(step);
    setRemainingSeconds(getStepConfig(step).default_timer_minutes * 60);
    onStepSelected?.(step);

    if (meta.current_step !== step) {
      try {
        const updatedMeta = await api.savePaperMeta(meta.paper_id, {
          ...meta,
          current_step: step,
        });
        if (currentPaperIdRef.current === meta.paper_id) {
          onMetaUpdated(updatedMeta);
        }
        await onRefreshState();
      } catch {
        // Non-fatal metadata update
      }
    }
  };

  const handleAddManualSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    try {
      const record = parseManualSessionString(manualInput.trim(), manualStep);
      const nextFile: PaperSessionsFile = {
        ...sessionsFile,
        sessions: [...sessionsFile.sessions, record],
      };
      const saved = await api.saveSessionsFile(meta.paper_id, nextFile);
      onSessionsUpdated(saved);
      await onRefreshState();
      setTimerNotice(`已补录时段：${record.formatted}`);
    } catch (err) {
      setManualError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBeginEditSession = (record: ReadingSessionRecord) => {
    setEditingSessionId(record.id);
    setEditingFormatted(record.formatted);
    setEditingStep(record.step);
    setEditError(null);
  };

  const handleSaveEditedSession = async (record: ReadingSessionRecord) => {
    setEditError(null);
    try {
      const updatedRecord = updateManualSessionRecord(
        record,
        editingFormatted.trim(),
        editingStep
      );
      const nextSessions = sessionsFile.sessions.map((s) =>
        s.id === record.id ? updatedRecord : s
      );
      const saved = await api.saveSessionsFile(meta.paper_id, {
        ...sessionsFile,
        sessions: nextSessions,
      });
      onSessionsUpdated(saved);
      await onRefreshState();
      setEditingSessionId(null);
      setTimerNotice(`已更新时段：${updatedRecord.formatted}`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : String(err));
    }
  };

  const currentStepInfo = useMemo(() => getStepConfig(activeStep), [getStepConfig, activeStep]);
  const totalMinutes = useMemo(() => computeTotalMinutesFromSessions(sessionsFile), [sessionsFile]);

  return (
    <section className="five-step-bar" data-testid="five-step-timer-bar" aria-label="五步精读计时与引导">
      <div className="five-step-top-row">
        <div className="five-step-pills" role="tablist" aria-label="分层剥洋葱五步法">
          {readingWorkflow.steps.map((s) => {
            const stepSecs = sessionsFile.step_durations_seconds[s.step] ?? 0;
            const isActive = activeStep === s.step;
            return (
              <button
                key={s.step}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`step-pill-btn ${isActive ? 'active' : ''}`}
                data-testid={`step-pill-${s.step}`}
                onClick={() => void handleSelectStep(s.step)}
              >
                <span className="step-pill-num">{s.step}</span>
                <span>{s.tag}</span>
                <span className="step-pill-time">
                  {s.default_timer_minutes}m{stepSecs > 0 ? ` · 已${formatMinutesCompact(stepSecs)}` : ''}
                </span>
              </button>
            );
          })}
        </div>

        <div className="timer-controls-group">
          <span
            className={`timer-clock-display ${isRunning ? 'running' : ''}`}
            data-testid="timer-clock-display"
          >
            {formatMMSS(remainingSeconds)}
          </span>

          {!isRunning ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="timer-start-btn"
              onClick={handleStart}
            >
              开始计时
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="timer-pause-btn"
              onClick={() => void handlePause()}
            >
              暂停并落盘
            </button>
          )}

          <button
            type="button"
            className="btn btn-sm btn-sage"
            data-testid="timer-stop-btn"
            onClick={() => void handleStopAndRecord()}
          >
            结束并记录
          </button>

          <button
            type="button"
            className="btn btn-sm"
            data-testid="toggle-sessions-history-btn"
            onClick={() =>
              setShowHistory((v) => {
                const next = !v;
                if (next && !manualInputDirtyRef.current) {
                  setManualInput(buildDefaultManualSessionInput());
                }
                return next;
              })
            }
          >
            时段记录 ({sessionsFile.sessions.length} · {totalMinutes}m)
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowInstructions((v) => !v)}
            aria-label={showInstructions ? '收起步骤提示' : '展开步骤提示'}
          >
            {showInstructions ? '收起提示' : '步骤提示'}
          </button>
        </div>
      </div>

      {showInstructions && (
        <div className="step-guide-banner" data-testid="step-guide-banner">
          <div className="step-guide-text">
            <div className="step-guide-goal">
              第 {currentStepInfo.step} 步 · {currentStepInfo.title}（建议 {currentStepInfo.default_timer_minutes} 分钟）：
              {currentStepInfo.goal}
            </div>
            <ul className="step-guide-instructions">
              {currentStepInfo.instructions.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
          {timerNotice && (
            <span className="status-pill sage" data-testid="timer-notice">
              {timerNotice}
            </span>
          )}
        </div>
      )}

      {!showInstructions && timerNotice && (
        <div style={{ fontSize: 12, color: 'var(--color-sage)' }} data-testid="timer-notice">
          {timerNotice}
        </div>
      )}

      {showHistory && (
        <div className="sessions-history-panel" data-testid="sessions-history-panel">
          <form className="session-manual-form" onSubmit={(e) => void handleAddManualSession(e)}>
            <label htmlFor="manual-session-input" style={{ fontSize: 12, fontWeight: 600 }}>
              补录时段（HH:MM-HH:MM, YYYY/MM/DD）：
            </label>
            <input
              id="manual-session-input"
              className="input-control"
              data-testid="manual-session-input"
              value={manualInput}
              onChange={(e) => {
                manualInputDirtyRef.current = true;
                setManualInput(e.target.value);
              }}
              placeholder="20:15-20:42, 2026/12/23"
              style={{ width: 210 }}
            />
            <select
              aria-label="补录对应步骤"
              className="input-control"
              data-testid="manual-session-step-select"
              value={manualStep}
              onChange={(e) => setManualStep(Number(e.target.value) as ReadingStepNumber)}
            >
              {readingWorkflow.steps.map((s) => (
                <option key={s.step} value={s.step}>
                  第 {s.step} 步 · {s.tag}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              data-testid="manual-session-submit-btn"
            >
              补录时段
            </button>
          </form>

          {manualError && (
            <div style={{ fontSize: 12, color: 'var(--color-crimson)' }} data-testid="session-form-error">
              {manualError}
            </div>
          )}

          {sessionsFile.sessions.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              暂无已记录阅读时段。点击“开始计时”或在上方补录历史时段。
            </div>
          ) : (
            <div className="session-history-list" data-testid="session-history-list">
              {[...sessionsFile.sessions].reverse().map((rec) => (
                <div key={rec.id} className="session-history-row" data-testid={`session-row-${rec.id}`}>
                  {editingSessionId === rec.id ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', width: '100%' }}>
                      <input
                        aria-label="编辑时段文本"
                        className="input-control"
                        data-testid="edit-session-input"
                        value={editingFormatted}
                        onChange={(e) => setEditingFormatted(e.target.value)}
                        style={{ width: 200 }}
                      />
                      <select
                        aria-label="编辑时段步骤"
                        className="input-control"
                        value={editingStep}
                        onChange={(e) => setEditingStep(Number(e.target.value) as ReadingStepNumber)}
                      >
                        {readingWorkflow.steps.map((s) => (
                          <option key={s.step} value={s.step}>
                            第 {s.step} 步
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid="save-edit-session-btn"
                        onClick={() => void handleSaveEditedSession(rec)}
                      >
                        保存修改
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setEditingSessionId(null)}
                      >
                        取消
                      </button>
                      {editError && (
                        <span style={{ fontSize: 11.5, color: 'var(--color-crimson)' }} data-testid="edit-session-error">
                          {editError}
                        </span>
                      )}
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span className="session-formatted-code">{rec.formatted}</span>
                        <span className="status-pill indigo">第 {rec.step} 步</span>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {Math.round(rec.duration_seconds / 60)} 分钟（{rec.duration_seconds}s · {rec.entry_mode === 'auto' ? '自动' : '手动'}）
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`edit-session-btn-${rec.id}`}
                        onClick={() => handleBeginEditSession(rec)}
                      >
                        编辑
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
