// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  createEmptyUserNotes,
  ECONOMICS_PRESET_DATA,
  type UserNotes,
} from '@anti-economic/core';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SevenColumnNotes } from '../src/components/SevenColumnNotes.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

describe('Gate 2 Challenger Regression: SevenColumnNotes Concurrent Edit During In-Flight Save', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
    vi.useRealTimers();
  });

  it('preserves user edits typed while an earlier saveUserNotes IPC call is still in-flight', async () => {
    vi.useFakeTimers();

    let resolveFirstSave!: (val: { notes: UserNotes; indexItem: never }) => void;
    const savedPayloads: UserNotes[] = [];
    let callCount = 0;

    const mockApi = {
      saveUserNotes: vi.fn((_paperId: string, notes: UserNotes) => {
        callCount += 1;
        savedPayloads.push(notes);
        if (callCount === 1) {
          return new Promise<{ notes: UserNotes; indexItem: never }>((resolve) => {
            resolveFirstSave = resolve;
          });
        }
        return Promise.resolve({
          notes: { ...notes, updated_at: `2026-12-23T12:00:0${callCount}.000Z` },
          indexItem: {} as never,
        });
      }),
    } as unknown as AntiEconomicDesktopApi;

    setDesktopApiForTesting(mockApi);

    const initialNotes = createEmptyUserNotes('2026-12-23T12:00:00.000Z');
    const onNotesUpdated = vi.fn();

    render(
      <SevenColumnNotes
        paperId="p011"
        initialNotes={initialNotes}
        aiRef={null}
        noteTemplate={ECONOMICS_PRESET_DATA.note_template}
        onNotesUpdated={onNotesUpdated}
        onAiRefUpdated={vi.fn()}
        onOpenQuestionDrawer={vi.fn()}
        onRefreshState={vi.fn(async () => undefined)}
      />
    );

    const basicInput = screen.getByTestId('note-textarea-basic_info') as HTMLTextAreaElement;

    // 1. User enters first draft and blurs -> triggers immediate in-flight save #1
    fireEvent.change(basicInput, { target: { value: 'Draft A' } });
    fireEvent.blur(basicInput);
    expect(mockApi.saveUserNotes).toHaveBeenCalledTimes(1);

    // 2. While save #1 is still in-flight, user continues typing
    fireEvent.change(basicInput, { target: { value: 'Draft A + Critical Edit' } });
    expect(basicInput.value).toBe('Draft A + Critical Edit');

    // 3. Save #1 resolves with stale 'Draft A'
    await act(async () => {
      resolveFirstSave({
        notes: {
          ...savedPayloads[0]!,
          updated_at: '2026-12-23T12:00:01.000Z',
        },
        indexItem: {} as never,
      });
    });

    // Must NOT revert textarea back to 'Draft A'
    expect(basicInput.value).toBe('Draft A + Critical Edit');

    // 4. Advance debounce timer -> save #2 must persist the newer edit
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(mockApi.saveUserNotes).toHaveBeenCalledTimes(2);
    expect(savedPayloads[1]!.basic_info).toBe('Draft A + Critical Edit');
  });
});
