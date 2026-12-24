// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PageVisionParseInput,
  type PaperBundle,
  type PaperVisionCacheFile,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperReader } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function makeGarbledSlideBundle(): PaperBundle {
  const now = '2026-12-24T10:00:00.000Z';
  return {
    meta: {
      paper_id: 'p_game_slides',
      dir_name: 'p_game_slides_dir',
      preset_id: null,
      title: 'Oligopoly and Game Theory',
      chinese_title: '寡头及博弈论',
      author: 'Slides',
      year: 2026,
      journal: '',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'micro_mechanism',
      math_level: '中',
      math_level_score: 2,
      suggested_stage: '精读',
      suggested_order: null,
      tags: ['博弈论'],
      reason: '测试讲义',
      source_rel_path: 'source/game.pdf',
      source_type: 'pdf',
      current_step: 1,
      created_at: now,
      updated_at: now,
      last_opened_at: now,
    },
    notesUser: {
      basic_info: '',
      research_question: '',
      marginal_contribution: '',
      mechanism_or_identification: '',
      key_findings: '',
      critical_thinking: '',
      other_text: '',
      no_other_supplement: false,
      open_questions: [],
      first_completed_at: null,
      updated_at: now,
    },
    notesAiRef: null,
    sessions: {
      paper_id: 'p_game_slides',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: 'Ǻ‚ĴAȃû ȀǦƇŭ ŝǈŷŉ',
      pageCount: 2,
      garbledPageCount: 2,
      pages: [
        { pageNumber: 1, text: 'Ǻ‚ĴAȃû', textQuality: 'garbled', garbleRatio: 0.75 },
        { pageNumber: 2, text: 'ȀǦƇŭ', textQuality: 'garbled', garbleRatio: 0.8 },
      ],
      layoutVersion: '2.0.0',
    },
  };
}

describe('Phase 3 UI: On-Demand Full-Page & Region-Crop Vision Parsing in PaperReader', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
  });

  it('shows garble protection banner, runs full-page & region-crop vision parse, renders KaTeX/table card, and inserts into notes', async () => {
    const onInsertNoteSnippet = vi.fn();
    const parsePageVision = vi.fn(async (input: PageVisionParseInput) => {
      const entry = {
        id: `vis_${input.mode}`,
        pageNumber: input.pageNumber,
        mode: input.mode,
        region: input.region,
        imageHash: input.imageHash,
        markdown:
          input.mode === 'region_crop'
            ? '局部识别：古诺交点 $q_1 = q_2 = 8/3$。'
            : '| 甲\\乙 | 检举 | 沉默 |\n| --- | --- | --- |\n| 检举 | (5,5) 【双圈: 纳什均衡】 | (0,10) |',
        detectedElements: input.mode === 'region_crop' ? (['chart', 'formula'] as const) : (['table', 'game_matrix'] as const),
        provider: 'Gemini Flash',
        model: 'gemini-2.5-flash',
        parsedAt: '2026-12-24T10:05:00.000Z',
      };
      const cache: PaperVisionCacheFile = {
        schema_version: '1.0.0',
        paper_id: input.paperId,
        pages: {
          [input.pageNumber]: [
            {
              ...entry,
              detectedElements: [...entry.detectedElements],
            },
          ],
        },
        updated_at: '2026-12-24T10:05:00.000Z',
      };
      return {
        entry: { ...entry, detectedElements: [...entry.detectedElements] },
        cache,
      };
    });

    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      getPaperVisionCache: async () => ({
        schema_version: '1.0.0',
        paper_id: 'p_game_slides',
        pages: {},
        updated_at: '2026-12-24T10:00:00.000Z',
      }),
      parsePageVision,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const fakePdfJsLoader = async () => ({
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({
              width: 600 * scale,
              height: 400 * scale,
            }),
            render: () => ({ promise: Promise.resolve() }),
          }),
          destroy: async () => undefined,
        }),
      }),
    });

    render(
      <PaperReader
        bundle={makeGarbledSlideBundle()}
        sourceBytes={new Uint8Array([37, 80, 68, 70])}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        onInsertNoteSnippet={onInsertNoteSnippet}
        pdfJsLoader={fakePdfJsLoader}
      />
    );

    // 1. Garble protection banner visible immediately
    expect(screen.getByTestId('pdf-garble-warning')).toHaveTextContent('字体编码乱码');

    // 2. Click on-demand full-page vision parse
    fireEvent.click(screen.getByTestId('pdf-vision-parse-page-btn'));
    const card = await screen.findByTestId('pdf-vision-result-card');
    expect(card).toHaveTextContent('纳什均衡');
    expect(parsePageVision).toHaveBeenCalledTimes(1);
    expect(parsePageVision.mock.calls[0]![0].mode).toBe('full_page');

    // Insert parsed result into right-hand 7-column notes
    fireEvent.click(screen.getByTestId('vision-insert-note-vis_full_page'));
    expect(onInsertNoteSnippet).toHaveBeenCalledWith(
      'mechanism_or_identification',
      expect.stringContaining('纳什均衡')
    );

    // 3. Toggle region crop mode and drag a box over the PDF canvas
    fireEvent.click(screen.getByTestId('pdf-vision-crop-btn'));
    const cropOverlay = screen.getByTestId('pdf-vision-crop-overlay');
    fireEvent(
      cropOverlay,
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })
    );
    fireEvent(
      cropOverlay,
      new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 300, clientY: 220 })
    );
    fireEvent(
      cropOverlay,
      new MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 300, clientY: 220 })
    );

    await waitFor(() => {
      expect(parsePageVision).toHaveBeenCalledTimes(2);
    });
    expect(parsePageVision.mock.calls[1]![0].mode).toBe('region_crop');
    expect(screen.getByTestId('pdf-vision-result-card')).toHaveTextContent('古诺交点');
  });
});
