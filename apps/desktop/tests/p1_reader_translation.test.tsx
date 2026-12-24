// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {
  ECONOMICS_PRESET_DATA,
  type PaperBundle,
  type PaperFullTranslationCache,
  type TranslationResult,
} from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaperReader } from '../src/components/PaperReader.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function createMockBundle(): PaperBundle {
  const now = '2026-12-23T12:00:00.000Z';
  return {
    meta: {
      paper_id: 'paper_001',
      dir_name: 'paper_001_lemons',
      preset_id: 4,
      title: 'The Market for Lemons',
      chinese_title: '柠檬市场',
      author: 'George A. Akerlof',
      year: 1970,
      journal: 'QJE',
      nobel_laureate_work: true,
      nobel_year: 2001,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'micro_mechanism',
      math_level: '极低',
      math_level_score: 1,
      suggested_stage: '热身必读',
      suggested_order: 2,
      tags: ['信息不对称'],
      reason: '经典信息经济学论文',
      source_rel_path: 'source/lemons.md',
      source_type: 'md',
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
      paper_id: 'paper_001',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: {
      hasTextLayer: true,
      fullText: 'Information asymmetry causes adverse selection in used car markets.',
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          text: 'Information asymmetry causes adverse selection in used car markets.',
        },
      ],
    },
  };
}

describe('Plugin 1 UI: PaperReader full-text toggle & selection economics translation', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
  });

  it('toggles seamlessly between 原文, 译文, and 双语对照 and clears cache', async () => {
    const cached: PaperFullTranslationCache = {
      schema_version: '1.1.0',
      paper_id: 'paper_001',
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'Mock AI',
      model: 'mock-1',
      source_fingerprint: 'fp_1',
      translated_at: '2026-12-23T12:05:00.000Z',
      total_segments: 1,
      completed_segments: 1,
      is_complete: true,
      segments: [
        {
          index: 0,
          source: 'Information asymmetry causes adverse selection in used car markets.',
          translated: '信息不对称会在二手车市场引发逆向选择。',
        },
      ],
      full_translated_text: '信息不对称会在二手车市场引发逆向选择。',
    };

    const translateFullPaper = vi.fn(async () => cached);
    const deletePaperTranslation = vi.fn(async () => undefined);
    const translateSelection = vi.fn(
      async (): Promise<TranslationResult> => ({
        translatedText: '逆向选择导致市场萎缩。',
        targetLang: 'zh-CN',
        providerName: 'Mock AI (mock-1)',
        plainSummary: '次品驱逐良品。',
        economicsTerms: [
          { term: '逆向选择', original: 'Adverse Selection', explanation: '信息不对称引发的劣币驱逐良币。' },
        ],
      })
    );

    setDesktopApiForTesting({
      getPaperTranslation: async () => null,
      translateFullPaper,
      deletePaperTranslation,
      translateSelection,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    const bundle = createMockBundle();
    const bytes = new TextEncoder().encode(bundle.extractedText!.fullText);
    const onInsertNoteSnippet = vi.fn();

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={bytes}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
        onInsertNoteSnippet={onInsertNoteSnippet}
      />
    );

    // Defaults to original text (never auto-calls AI)
    expect(screen.getByTestId('markdown-reader-content')).toHaveTextContent(
      'Information asymmetry causes adverse selection'
    );
    expect(translateFullPaper).not.toHaveBeenCalled();

    // Click 全文翻译 → switches to translated view
    fireEvent.click(screen.getByTestId('reader-full-translate-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('reader-translated-view')).toHaveTextContent(
        '信息不对称会在二手车市场引发逆向选择。'
      );
    });

    // Switch to 双语对照
    fireEvent.click(screen.getByTestId('reader-mode-bilingual'));
    expect(screen.getByTestId('reader-bilingual-view')).toHaveTextContent('原文 · 第 1 段');
    expect(screen.getByTestId('reader-bilingual-view')).toHaveTextContent(
      '信息不对称会在二手车市场引发逆向选择。'
    );

    // Switch back to 原文 anytime
    fireEvent.click(screen.getByTestId('reader-mode-original'));
    expect(screen.getByTestId('markdown-reader-content')).toHaveTextContent(
      'Information asymmetry causes adverse selection'
    );

    // Clear translation cache
    fireEvent.click(screen.getByTestId('reader-clear-translation-btn'));
    await waitFor(() => {
      expect(deletePaperTranslation).toHaveBeenCalledWith('paper_001');
    });
  });

  it('triggers background ensureStructuredText for legacy extractedText and preserves active_range + variant isolation on cached reload', async () => {
    const bundle = createMockBundle();
    const upgraded = {
      ...bundle.extractedText!,
      layoutVersion: '2.0.0',
      processingStrategy: 'direct_structured_editable' as const,
      paragraphs: [
        {
          index: 1,
          pageStart: 1,
          pageEnd: 1,
          blockType: 'body' as const,
          text: 'First paragraph.',
        },
        {
          index: 2,
          pageStart: 1,
          pageEnd: 1,
          blockType: 'body' as const,
          text: 'Second paragraph.',
        },
      ],
      pages: [
        {
          pageNumber: 1,
          text: 'First paragraph.\n\nSecond paragraph.',
          blocks: [
            { id: 'p1_b1', pageNumber: 1, blockType: 'body' as const, paragraphIndex: 1, text: 'First paragraph.' },
            { id: 'p1_b2', pageNumber: 1, blockType: 'body' as const, paragraphIndex: 2, text: 'Second paragraph.' },
          ],
        },
      ],
    };

    const cachedWithRange: PaperFullTranslationCache = {
      schema_version: '1.2.0',
      paper_id: 'paper_001',
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'Mock AI',
      model: 'mock-1',
      source_fingerprint: 'fp_1',
      translated_at: '2026-12-24T01:00:00.000Z',
      total_segments: 2,
      completed_segments: 2,
      is_complete: true,
      active_range: { startParagraph: 2, endParagraph: 2 },
      segments: [
        { index: 0, paragraphIndex: 1, source: 'First paragraph.', translated: '第一段译文。' },
        { index: 1, paragraphIndex: 2, source: 'Second paragraph.', translated: '第二段译文。' },
      ],
      full_translated_text: '第二段译文。',
      paragraph_variants: {
        'zh-CN::academic': {
          1: {
            paragraphIndex: 1,
            source: 'First paragraph.',
            translated: '第一段译文。',
            translated_at: '2026-12-24T01:00:00.000Z',
            style: 'academic',
            target_lang: 'zh-CN',
            model: 'mock-1',
          },
          2: {
            paragraphIndex: 2,
            source: 'Second paragraph.',
            translated: '第二段译文。',
            translated_at: '2026-12-24T01:00:00.000Z',
            style: 'academic',
            target_lang: 'zh-CN',
            model: 'mock-1',
          },
        },
      },
    };

    const ensureStructuredText = vi.fn(async () => upgraded);
    setDesktopApiForTesting({
      ensureStructuredText,
      getPaperTranslation: async () => cachedWithRange,
      writeClipboardText: vi.fn(async () => undefined),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地用户' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
    } as unknown as AntiEconomicDesktopApi);

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={new TextEncoder().encode('First paragraph.\n\nSecond paragraph.')}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    await waitFor(() => {
      expect(ensureStructuredText).toHaveBeenCalledWith('paper_001');
    });

    await waitFor(() => {
      expect(screen.getByTestId('reader-mode-translated')).not.toBeDisabled();
    });
    fireEvent.click(screen.getByTestId('reader-mode-translated'));
    const translatedView = await screen.findByTestId('reader-translated-view');
    expect(translatedView).toHaveTextContent('第二段译文。');
    expect(translatedView).not.toHaveTextContent('第一段译文。');
  });
});
