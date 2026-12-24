// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyPaperSessionsFile,
  createEmptyUserNotes,
  ECONOMICS_PRESET_DATA,
  type PaperBundle,
  type PaperMeta,
} from '@anti-economic/core';
import { CitationExportModal } from '../src/components/CitationExportModal.js';
import { FiveStepTimerBar } from '../src/components/FiveStepTimerBar.js';
import {
  PaperReader,
  renderMarkdownWithKatex,
  sanitizeRenderedHtml,
} from '../src/components/PaperReader.js';
import { SplitPane } from '../src/components/SplitPane.js';
import { sanitizeM5Html } from '../src/pages/DiscoverPage.js';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

function makeBundle(overrides: Partial<PaperMeta> = {}): PaperBundle {
  const meta: PaperMeta = {
    paper_id: 'p_audit_1',
    dir_name: 'p_audit_1',
    preset_id: null,
    title: 'Audit Paper',
    chinese_title: '审计测试论文',
    author: 'Tester',
    year: 2026,
    journal: 'AER',
    nobel_laureate_work: false,
    nobel_year: null,
    is_jep_open_access: false,
    free_access_hint: '',
    tier: '',
    tier_code: 'empirical',
    math_level: '',
    math_level_score: 0,
    suggested_stage: '测试',
    suggested_order: 1,
    tags: ['DID'],
    reason: '',
    source_rel_path: 'source/audit.md',
    source_type: 'md',
    current_step: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_opened_at: null,
    ...overrides,
  };
  return {
    meta,
    notesUser: createEmptyUserNotes('2026-01-01T00:00:00.000Z'),
    notesAiRef: null,
    sessions: createEmptyPaperSessionsFile(meta.paper_id, '2026-01-01T00:00:00.000Z'),
    extractedText: {
      hasTextLayer: true,
      fullText: 'Market price rose from $10 million to $25 million in equilibrium.',
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          text: 'Market price rose from $10 million to $25 million in equilibrium.',
          blocks: [
            {
              id: 'p1_b1',
              pageNumber: 1,
              blockType: 'body',
              paragraphIndex: 1,
              text: 'Market price rose from $10 million to $25 million in equilibrium.',
            },
          ],
        },
      ],
      paragraphs: [
        {
          index: 1,
          pageStart: 1,
          pageEnd: 1,
          blockType: 'body',
          text: 'Market price rose from $10 million to $25 million in equilibrium.',
        },
      ],
      layoutVersion: '2.0.0',
    },
  };
}

function installMockApi(partial: Partial<AntiEconomicDesktopApi> = {}) {
  const api = {
    getPaperTranslation: vi.fn().mockResolvedValue(null),
    getPaperAnnotations: vi.fn().mockResolvedValue({
      schema_version: '1.0.0',
      paper_id: 'p_audit_1',
      items: [],
      updated_at: '2026-01-01T00:00:00.000Z',
    }),
    savePaperAnnotations: vi.fn().mockImplementation(async (_id, ann) => ann),
    savePaperMeta: vi.fn().mockImplementation(async (_id, meta) => meta),
    appendReadingSessions: vi.fn().mockImplementation(async (id, recs) => ({
      paper_id: id,
      step_durations_seconds: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
      sessions: recs,
      updated_at: new Date().toISOString(),
    })),
    writeClipboardText: vi.fn().mockResolvedValue(undefined),
    openSafeExternal: vi.fn().mockResolvedValue(undefined),
    onTranslationProgress: vi.fn().mockReturnValue(() => undefined),
    onBeforeQuitFlush: vi.fn().mockReturnValue(() => undefined),
    ...partial,
  } as unknown as AntiEconomicDesktopApi;
  (window as unknown as { antiEconomic: AntiEconomicDesktopApi }).antiEconomic = api;
  return api;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Audit UI Regression Suite: Reader, SplitPane, Timer & Security', () => {
  it('blocks obfuscated XSS schemes and avoids mangling economics dollar amounts in KaTeX', () => {
    const xss1 = sanitizeRenderedHtml('<a href="java&#x09;script:alert(1)">x</a><template><script>bad()</script></template>');
    expect(xss1).not.toContain('javascript:');
    expect(xss1).not.toContain('href=');
    expect(xss1).not.toContain('<template');

    const xss2 = sanitizeM5Html('<a href="data:image/svg+xml,<svg/>" formaction="javascript:alert(1)">y</a>');
    expect(xss2).not.toContain('data:image/svg+xml');
    expect(xss2).not.toContain('formaction');

    const rendered = renderMarkdownWithKatex(
      'Revenue rose from $10 million to $25 million, while $\\beta_1 > 0$ holds.'
    );
    expect(rendered).toContain('$10 million to $25 million');
    expect(rendered).toContain('katex');
  });

  it('keeps annotation popover open while typing inside annotation textarea (mouseUp/keyUp stopPropagation)', async () => {
    installMockApi();
    const bundle = makeBundle();

    render(
      <PaperReader
        bundle={bundle}
        sourceBytes={new TextEncoder().encode(bundle.extractedText!.fullText)}
        paperSources={ECONOMICS_PRESET_DATA.paper_sources}
        currentStep={1}
        blindfoldActive={false}
        onToggleBlindfold={() => undefined}
        onSourceAttached={() => undefined}
        onRefreshState={async () => undefined}
      />
    );

    const paraEl = await screen.findByTestId('structured-para-1');
    const textNode = paraEl.querySelector('[data-annotatable-body="true"]')?.firstChild;
    expect(textNode).toBeTruthy();

    // Simulate selecting text in the reader
    const selectionMock = {
      toString: () => 'Market price',
      anchorNode: textNode,
      rangeCount: 0,
      removeAllRanges: vi.fn(),
    };
    const selSpy = vi
      .spyOn(window, 'getSelection')
      .mockReturnValue(selectionMock as unknown as Selection);

    fireEvent.mouseUp(paraEl);
    expect(await screen.findByTestId('selection-popover-bar')).toBeInTheDocument();

    // Open annotation bubble
    fireEvent.click(screen.getByTestId('selection-annotate-btn'));
    const textarea = await screen.findByTestId('annotation-note-input');

    // Now browser selection is collapsed (empty) while user clicks & types inside the textarea
    selSpy.mockReturnValue({
      toString: () => '',
      anchorNode: textarea,
      rangeCount: 0,
      removeAllRanges: vi.fn(),
    } as unknown as Selection);

    fireEvent.mouseUp(textarea);
    fireEvent.change(textarea, { target: { value: '重要价格机制' } });
    fireEvent.keyUp(textarea, { key: 'a' });

    // Popover and typed text must remain open and intact!
    expect(screen.getByTestId('annotation-note-popover')).toBeInTheDocument();
    expect(screen.getByTestId('annotation-note-input')).toHaveValue('重要价格机制');
  });

  it('commits SplitPane onRatioChange only on drag end and disables transition during drag', () => {
    const onRatioChange = vi.fn();
    render(
      <SplitPane
        initialRatio={50}
        onRatioChange={onRatioChange}
        left={<div>L</div>}
        right={<div>R</div>}
      />
    );

    const container = screen.getByTestId('split-pane').querySelector('.split-pane-container')!;
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
      right: 1000,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const resizer = screen.getByTestId('split-pane-resizer');
    fireEvent.mouseDown(resizer, { clientX: 500 });
    expect(container.className).toContain('dragging');
    fireEvent.mouseMove(window, { clientX: 620 });
    fireEvent.mouseMove(window, { clientX: 650 });

    // Inline style updated immediately, but parent callback NOT spammed during drag
    expect(screen.getByTestId('split-pane-left')).toHaveStyle({ flexBasis: '65%' });
    expect(onRatioChange).not.toHaveBeenCalled();

    fireEvent.mouseUp(window);
    expect(container.className).not.toContain('dragging');
    expect(onRatioChange).toHaveBeenCalledTimes(1);
    expect(onRatioChange).toHaveBeenCalledWith(65);
  });

  it('does not reset an active timer when delayed savePaperMeta resolves after switching step', async () => {
    let resolveMetaSave!: (meta: PaperMeta) => void;
    const bundle = makeBundle({ current_step: 1 });
    installMockApi({
      savePaperMeta: vi.fn().mockImplementation(
        () =>
          new Promise<PaperMeta>((resolve) => {
            resolveMetaSave = resolve;
          })
      ),
    });

    const Wrapper: React.FC = () => {
      const [meta, setMeta] = React.useState(bundle.meta);
      return (
        <FiveStepTimerBar
          meta={meta}
          sessionsFile={bundle.sessions}
          readingWorkflow={ECONOMICS_PRESET_DATA.reading_workflow}
          onMetaUpdated={setMeta}
          onSessionsUpdated={() => undefined}
          onRefreshState={async () => undefined}
        />
      );
    };

    render(<Wrapper />);

    // Switch from Step 1 to Step 2 and immediately click Start before savePaperMeta resolves
    fireEvent.click(screen.getByTestId('step-pill-2'));
    fireEvent.click(screen.getByTestId('timer-start-btn'));
    expect(screen.getByTestId('timer-pause-btn')).toBeInTheDocument();

    // Delayed savePaperMeta resolves and updates meta.current_step -> 2
    resolveMetaSave({ ...bundle.meta, current_step: 2 });

    await waitFor(() => {
      // Timer must remain running!
      expect(screen.getByTestId('timer-pause-btn')).toBeInTheDocument();
    });
  });

  it('closes CitationExportModal on Escape key', () => {
    installMockApi();
    const onClose = vi.fn();
    render(<CitationExportModal open={true} bundle={makeBundle()} onClose={onClose} />);
    expect(screen.getByTestId('citation-export-modal')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
