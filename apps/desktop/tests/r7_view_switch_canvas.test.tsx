// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PaperBundle,
  type PaperFullTranslationCache,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMinimalPdfBuffer } from '../../../packages/core/tests/fixtures/minimal-pdf-builder.js';
import { PaperReader, type PdfJsModuleLike } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function createPdfBundle(segmentCount = 2): PaperBundle {
  const now = '2026-12-24T01:00:00.000Z';
  const paragraphs = Array.from({ length: segmentCount }, (_, idx) => ({
    index: idx + 1,
    pageStart: 1,
    pageEnd: 1,
    blockType: 'body' as const,
    text: `Paragraph ${idx + 1} empirical analysis of startup incentives.`,
  }));
  return {
    meta: {
      paper_id: 'p_r7',
      dir_name: 'p_r7_pdf',
      preset_id: null,
      title: 'Smooth PDF View Switching',
      chinese_title: 'PDF 流畅切换测试',
      author: 'Tester',
      year: 2026,
      journal: 'AER',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'empirical',
      math_level: '低',
      math_level_score: 1,
      suggested_stage: '',
      suggested_order: null,
      tags: [],
      reason: '',
      source_rel_path: 'source/test.pdf',
      source_type: 'pdf',
      current_step: 2,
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
      paper_id: 'p_r7',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: paragraphs.map((p) => p.text).join('\n\n'),
      pageCount: 2,
      layoutVersion: '2.0.0',
      processingStrategy: 'background_textify_with_canvas',
      paragraphs,
      pages: [
        {
          pageNumber: 1,
          text: paragraphs[0]!.text,
          blocks: [
            {
              id: 'p1_b1',
              pageNumber: 1,
              blockType: 'body',
              paragraphIndex: 1,
              text: paragraphs[0]!.text,
            },
          ],
          pageNumberLabel: '1',
        },
        {
          pageNumber: 2,
          text: paragraphs[1]?.text ?? 'Page 2',
          blocks: [
            {
              id: 'p2_b1',
              pageNumber: 2,
              blockType: 'body',
              paragraphIndex: 2,
              text: paragraphs[1]?.text ?? 'Page 2',
            },
          ],
          pageNumberLabel: '2',
        },
      ],
    },
  };
}

function createTranslationCache(segmentCount: number): PaperFullTranslationCache {
  const segments = Array.from({ length: segmentCount }, (_, idx) => ({
    index: idx,
    paragraphIndex: idx + 1,
    source: `Paragraph ${idx + 1} empirical analysis.`,
    translated: `第 ${idx + 1} 段实证分析译文。`,
  }));
  const paragraph_translations: PaperFullTranslationCache['paragraph_translations'] = {};
  for (const seg of segments) {
    paragraph_translations[seg.paragraphIndex!] = {
      paragraphIndex: seg.paragraphIndex!,
      source: seg.source,
      translated: seg.translated,
      translated_at: '2026-12-24T01:10:00.000Z',
      style: 'academic',
      target_lang: 'zh-CN',
      model: 'mock-1',
    };
  }
  return {
    schema_version: '1.2.0',
    paper_id: 'p_r7',
    target_lang: 'zh-CN',
    style: 'academic',
    provider: 'MockAI',
    model: 'mock-1',
    source_fingerprint: 'fp_r7',
    translated_at: '2026-12-24T01:10:00.000Z',
    total_segments: segmentCount,
    completed_segments: segmentCount,
    is_complete: true,
    segments,
    full_translated_text: segments.map((s) => s.translated).join('\n\n'),
    paragraph_translations,
    paragraph_variants: { 'zh-CN::academic': paragraph_translations },
  };
}

describe('R7: PDF Canvas Persistence, Zero-Redraw Switch & Paginated Bilingual View', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
    vi.restoreAllMocks();
  });

  it('keeps PDF canvas mounted & skips redundant page.render on original <-> bilingual <-> original, and re-renders on page/zoom or invalidation', async () => {
    const fakeCtx = {
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      getImageData: vi.fn(),
      putImageData: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx);

    const cancelSpy = vi.fn();
    const renderSpy = vi.fn(() => ({
      promise: Promise.resolve(),
      cancel: cancelSpy,
    }));

    const fakePdfJs: PdfJsModuleLike = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: async () => ({
            getViewport: ({ scale }: { scale: number }) => ({
              width: Math.round(612 * scale),
              height: Math.round(792 * scale),
            }),
            render: renderSpy,
            getTextContent: async () => ({ items: [{ str: 'PDF page text' }] }),
          }),
          destroy: async () => undefined,
        }),
      }),
    };

    const cached = createTranslationCache(2);
    setDesktopApiForTesting({
      getPaperTranslation: async () => cached,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const pdfBytes = buildMinimalPdfBuffer([
      { lines: ['Page 1 text'] },
      { lines: ['Page 2 text'] },
    ]);

    render(
      <PaperReader
        bundle={createPdfBundle(2)}
        sourceBytes={pdfBytes}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={2}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        pdfJsLoader={async () => fakePdfJs}
      />
    );

    const canvas = (await screen.findByTestId('pdf-canvas')) as HTMLCanvasElement;
    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(1);
    });
    expect(canvas.width).toBe(612);
    expect(canvas.height).toBe(792);

    const stageWrap = screen.getByTestId('pdf-stage-wrap');
    expect(stageWrap).not.toHaveClass('pdf-stage-hidden');

    // Switch original -> bilingual: canvas stays mounted in DOM, stage hidden via CSS
    await waitFor(() => {
      expect(screen.getByTestId('reader-mode-bilingual')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));
    expect(await screen.findByTestId('reader-bilingual-view')).toBeInTheDocument();
    expect(document.contains(canvas)).toBe(true);
    expect(stageWrap).toHaveClass('pdf-stage-hidden');
    expect(canvas.width).toBe(612);
    expect(canvas.height).toBe(792);

    // Switch bilingual -> original: zero redundant page.render!
    fireEvent.click(screen.getByTestId('reader-mode-original'));
    expect(stageWrap).not.toHaveClass('pdf-stage-hidden');
    expect(screen.getByTestId('pdf-canvas')).toBe(canvas);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // Flip to page 2 -> triggers render #2
    fireEvent.click(screen.getByTestId('pdf-next-page'));
    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(2);
    });

    // Switch to translated -> back to original on page 2 -> still render count 2
    fireEvent.click(screen.getByTestId('reader-mode-translated'));
    expect(await screen.findByTestId('reader-translated-view')).toBeInTheDocument();
    expect(stageWrap).toHaveClass('pdf-stage-hidden');
    fireEvent.click(screen.getByTestId('reader-mode-original'));
    expect(stageWrap).not.toHaveClass('pdf-stage-hidden');
    expect(renderSpy).toHaveBeenCalledTimes(2);

    // Zoom in -> triggers render #3 with updated dimensions
    fireEvent.click(screen.getByTestId('pdf-zoom-in'));
    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(3);
      expect(canvas.width).toBe(Math.round(612 * 1.15));
    });
  });

  it('paginates large bilingual segment lists (30 per page) to prevent main-thread freeze', async () => {
    const cached65 = createTranslationCache(65);
    setDesktopApiForTesting({
      getPaperTranslation: async () => cached65,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    render(
      <PaperReader
        bundle={createPdfBundle(65)}
        sourceBytes={null}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={2}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('reader-mode-bilingual')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));
    const bilingual = await screen.findByTestId('reader-bilingual-view');

    // Only first 30 rows mounted on page 1
    expect(bilingual.querySelectorAll('.bilingual-segment-row')).toHaveLength(30);
    expect(bilingual).toHaveTextContent('第 1 / 3 组');

    fireEvent.click(screen.getByRole('button', { name: '下一组段落' }));
    expect(bilingual.querySelectorAll('.bilingual-segment-row')).toHaveLength(30);
    expect(bilingual).toHaveTextContent('第 2 / 3 组');

    fireEvent.click(screen.getByRole('button', { name: '下一组段落' }));
    expect(bilingual.querySelectorAll('.bilingual-segment-row')).toHaveLength(5);
    expect(bilingual).toHaveTextContent('第 3 / 3 组');
  });
});
