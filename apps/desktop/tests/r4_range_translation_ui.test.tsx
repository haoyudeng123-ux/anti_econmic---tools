// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PaperBundle,
  type PaperFullTranslationCache,
  type RangeTranslationOptionsInput,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperReader } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function createStructuredBundle(): PaperBundle {
  const now = '2026-12-24T01:00:00.000Z';
  const paragraphs = [
    { index: 1, pageStart: 1, pageEnd: 1, blockType: 'heading' as const, text: '1 Introduction' },
    {
      index: 2,
      pageStart: 1,
      pageEnd: 1,
      blockType: 'body' as const,
      text: 'QSBS tax incentives reduce the effective cost of capital for angel investors.',
    },
    {
      index: 3,
      pageStart: 1,
      pageEnd: 1,
      blockType: 'body' as const,
      text: 'We use difference-in-differences across states to identify causal startup effects.',
    },
    {
      index: 4,
      pageStart: 2,
      pageEnd: 2,
      blockType: 'body' as const,
      text: 'Parallel trends hold prior to state tax enactment in 2012.',
    },
  ];
  return {
    meta: {
      paper_id: 'p_r4',
      dir_name: 'p_r4_qsbs',
      preset_id: null,
      title: 'Startup Tax Incentives',
      chinese_title: '初创企业税收激励',
      author: 'Denes et al.',
      year: 2024,
      journal: 'JFE',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'empirical',
      math_level: '低',
      math_level_score: 2,
      suggested_stage: '',
      suggested_order: null,
      tags: ['DID', 'QSBS'],
      reason: 'Empirical VC study',
      source_rel_path: 'source/qsbs.md',
      source_type: 'md',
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
      paper_id: 'p_r4',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: paragraphs.map((p) => p.text).join('\n\n'),
      pageCount: 2,
      layoutVersion: '2.0.0',
      processingStrategy: 'direct_structured_editable',
      paragraphs,
      pages: [
        {
          pageNumber: 1,
          text: paragraphs.slice(0, 3).map((p) => p.text).join('\n\n'),
          blocks: paragraphs.slice(0, 3).map((p, i) => ({
            id: `p1_b${i + 1}`,
            pageNumber: 1,
            blockType: p.blockType,
            paragraphIndex: p.index,
            text: p.text,
          })),
        },
        {
          pageNumber: 2,
          text: paragraphs[3]!.text,
          blocks: [
            {
              id: 'p2_b1',
              pageNumber: 2,
              blockType: 'body',
              paragraphIndex: 4,
              text: paragraphs[3]!.text,
            },
          ],
        },
      ],
    },
  };
}

describe('R4 UI: Range Translation [start, end] & Same-Source Dual Views', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
  });

  it('validates range bounds, calls translateRange, and syncs both translated and bilingual views from active_range/all', async () => {
    const bundle = createStructuredBundle();
    const bytes = new TextEncoder().encode(bundle.extractedText!.fullText);

    const translateRange = vi.fn(
      async (_paperId: string, opts: RangeTranslationOptionsInput): Promise<PaperFullTranslationCache> => ({
        schema_version: '1.2.0',
        paper_id: 'p_r4',
        target_lang: opts.targetLang ?? 'zh-CN',
        style: opts.style ?? 'academic',
        provider: 'MockAI',
        model: 'mock-r4',
        source_fingerprint: 'fp_r4',
        translated_at: '2026-12-24T01:05:00.000Z',
        total_segments: 4,
        completed_segments: 3,
        is_complete: false,
        active_range: { startParagraph: opts.startParagraph, endParagraph: opts.endParagraph },
        translated_ranges: [
          { startParagraph: 1, endParagraph: 1, translated_at: '2026-12-24T01:01:00.000Z' },
          {
            startParagraph: opts.startParagraph,
            endParagraph: opts.endParagraph,
            translated_at: '2026-12-24T01:05:00.000Z',
          },
        ],
        segments: [
          { index: 0, paragraphIndex: 1, source: '1 Introduction', translated: '1 引言（已缓存）' },
          {
            index: 1,
            paragraphIndex: 2,
            source: 'QSBS tax incentives reduce the effective cost of capital for angel investors.',
            translated: 'QSBS 税收激励降低了天使投资人的有效资本成本。',
          },
          {
            index: 2,
            paragraphIndex: 3,
            source: 'We use difference-in-differences across states to identify causal startup effects.',
            translated: '我们采用跨州双重差分法识别其对初创企业的因果效应。',
          },
        ],
        full_translated_text:
          'QSBS 税收激励降低了天使投资人的有效资本成本。\n\n我们采用跨州双重差分法识别其对初创企业的因果效应。',
        paragraph_variants: {
          'zh-CN::academic': {
            1: {
              paragraphIndex: 1,
              source: '1 Introduction',
              translated: '1 引言（已缓存）',
              translated_at: '2026-12-24T01:01:00.000Z',
              style: 'academic',
              target_lang: 'zh-CN',
              model: 'mock-r4',
            },
            2: {
              paragraphIndex: 2,
              source: 'QSBS tax incentives reduce the effective cost of capital for angel investors.',
              translated: 'QSBS 税收激励降低了天使投资人的有效资本成本。',
              translated_at: '2026-12-24T01:05:00.000Z',
              style: 'academic',
              target_lang: 'zh-CN',
              model: 'mock-r4',
            },
            3: {
              paragraphIndex: 3,
              source: 'We use difference-in-differences across states to identify causal startup effects.',
              translated: '我们采用跨州双重差分法识别其对初创企业的因果效应。',
              translated_at: '2026-12-24T01:05:00.000Z',
              style: 'academic',
              target_lang: 'zh-CN',
              model: 'mock-r4',
            },
          },
        },
      })
    );

    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      translateRange,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={bytes}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={2}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    const startInput = screen.getByTestId('range-start-input') as HTMLInputElement;
    const endInput = screen.getByTestId('range-end-input') as HTMLInputElement;

    // Invalid range (start > end) shows validation error without invoking IPC
    fireEvent.change(startInput, { target: { value: '4' } });
    fireEvent.change(endInput, { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('translate-range-btn'));
    expect(await screen.findByTestId('reader-translation-status-banner')).toHaveTextContent(
      '段落区间无效'
    );
    expect(translateRange).not.toHaveBeenCalled();

    // Quick preset "全文" sets [1, 4]
    fireEvent.click(screen.getByTestId('range-preset-full-doc'));
    expect(startInput.value).toBe('1');
    expect(endInput.value).toBe('4');

    // Set [2, 3] and trigger range translation
    fireEvent.change(startInput, { target: { value: '2' } });
    fireEvent.change(endInput, { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('translate-range-btn'));

    await waitFor(() => {
      expect(translateRange).toHaveBeenCalledWith('p_r4', {
        startParagraph: 2,
        endParagraph: 3,
        targetLang: 'zh-CN',
        style: 'academic',
      });
    });

    // Bilingual view shows ONLY active_range [2, 3] (NOT paragraph 1)
    const bilingualView = await screen.findByTestId('reader-bilingual-view');
    expect(bilingualView).toHaveTextContent('QSBS 税收激励降低了天使投资人的有效资本成本。');
    expect(bilingualView).toHaveTextContent('我们采用跨州双重差分法识别其对初创企业的因果效应。');
    expect(bilingualView).not.toHaveTextContent('1 引言（已缓存）');

    // Translated view synchronously shows ONLY active_range [2, 3]
    fireEvent.click(screen.getByTestId('reader-mode-translated'));
    const translatedView = await screen.findByTestId('reader-translated-view');
    expect(translatedView).toHaveTextContent('QSBS 税收激励降低了天使投资人的有效资本成本。');
    expect(translatedView).toHaveTextContent('我们采用跨州双重差分法识别其对初创企业的因果效应。');
    expect(translatedView).not.toHaveTextContent('1 引言（已缓存）');

    // Toggle to "全部已译段落" -> includes paragraph 1 across both views
    fireEvent.click(screen.getByTestId('range-scope-all-btn'));
    expect(screen.getByTestId('reader-translated-view')).toHaveTextContent('1 引言（已缓存）');
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));
    expect(screen.getByTestId('reader-bilingual-view')).toHaveTextContent('1 引言（已缓存）');

    // Switching style to untranslated "accessible" isolates variants cleanly
    fireEvent.change(screen.getByTestId('reader-translate-style-select'), {
      target: { value: 'accessible' },
    });
    expect(screen.getByTestId('reader-bilingual-view')).not.toHaveTextContent(
      'QSBS 税收激励降低了天使投资人的有效资本成本。'
    );
    expect(screen.getByTestId('reader-bilingual-view')).toHaveTextContent(
      '当前切换的语言/翻译风格尚无缓存段落'
    );
  });
});
