// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import type { PaperBundle } from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CitationExportModal } from '../src/components/CitationExportModal.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function createBundle(): PaperBundle {
  const now = '2026-12-23T12:00:00.000Z';
  return {
    meta: {
      paper_id: 'paper_011',
      dir_name: 'paper_011_yetan',
      preset_id: null,
      title: '“中国经济学”寻根',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      journal: '中国社会科学',
      nobel_laureate_work: false,
      nobel_year: null,
      is_jep_open_access: false,
      free_access_hint: '',
      tier: '',
      tier_code: 'custom',
      math_level: '零',
      math_level_score: 0,
      suggested_stage: '自定义导入',
      suggested_order: null,
      tags: ['经济思想史'],
      reason: '',
      source_rel_path: null,
      source_type: 'none',
      current_step: 2,
      created_at: now,
      updated_at: now,
      last_opened_at: now,
    },
    notesUser: {
      basic_info: '叶坦 (1998) 考证汉语“经济”词源。',
      research_question: '中国现今经济学的“根”在哪里？',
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
      paper_id: 'paper_011',
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: [],
      updated_at: now,
    },
    extractedText: null,
  };
}

describe('Plugin 3 UI: CitationExportModal', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
  });

  it('copies GB/T 7714, switches to Markdown/Obsidian tab, and invokes saveTextExportFile', async () => {
    const writeClipboardText = vi.fn(async () => undefined);
    const saveTextExportFile = vi.fn(async () => ({
      canceled: false,
      filePath: 'C:\\Exports\\1998_notes.md',
    }));

    setDesktopApiForTesting({
      writeClipboardText,
      saveTextExportFile,
    } as unknown as AntiEconomicDesktopApi);

    render(<CitationExportModal open={true} bundle={createBundle()} onClose={() => undefined} />);

    expect(screen.getByTestId('gbt7714-preview')).toHaveTextContent(
      '叶坦. “中国经济学”寻根[J]. 中国社会科学, 1998.'
    );

    fireEvent.click(screen.getByTestId('copy-gbt7714-btn'));
    await waitFor(() => {
      expect(writeClipboardText).toHaveBeenCalledWith(
        '叶坦. “中国经济学”寻根[J]. 中国社会科学, 1998.'
      );
    });

    fireEvent.click(screen.getByTestId('export-tab-markdown'));
    expect((screen.getByTestId('markdown-export-preview') as HTMLTextAreaElement).value).toContain(
      'title: "“中国经济学”寻根"'
    );

    fireEvent.click(screen.getByTestId('save-markdown-export-btn'));
    await waitFor(() => {
      expect(saveTextExportFile).toHaveBeenCalledWith(
        expect.stringMatching(/\.md$/),
        expect.stringContaining('叶坦 (1998) 考证汉语“经济”词源'),
        'md'
      );
      expect(screen.getByTestId('citation-export-feedback')).toHaveTextContent('已成功导出保存至');
    });
  });
});
