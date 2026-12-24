import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AiClient,
  AiEconomicsTranslatorPlugin,
  computeTextFingerprint,
  splitDocumentIntoTranslationChunks,
  type AiHttpRequest,
  type AiHttpResponse,
  type AiProviderConfig,
  type AiTransport,
} from '../src/index.js';
import { bootstrapUserData, type FsStorageAdapter } from '../../storage-node/src/index.js';

const MOCK_PROVIDER: AiProviderConfig = {
  id: 'openai_test',
  provider: 'openai_compatible',
  label: 'Mock OpenAI',
  baseUrl: 'https://api.example.com/v1',
  model: 'mock-econ-model',
  apiKeyRef: 'openai_test',
};

describe('Plugin 1: AI Economics Translator & Full-Text Resumable Cache', () => {
  let tmpDir: string;
  let adapter: FsStorageAdapter;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anti-econ-p1-'));
    const boot = await bootstrapUserData(tmpDir, { seedPresets: false });
    adapter = boot.adapter;
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('splits long documents on paragraph boundaries without truncating text', () => {
    const p1 = 'First paragraph about adverse selection in used car markets. '.repeat(6).trim();
    const p2 = 'Second paragraph introducing difference-in-differences identification. '.repeat(6).trim();
    const p3 = 'Third paragraph discussing heterogeneous treatment effects. '.repeat(6).trim();
    const doc = `${p1}\n\n${p2}\n\n${p3}`;

    const chunks = splitDocumentIntoTranslationChunks(doc, 320);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.join('\n\n')).toContain('adverse selection');
    expect(chunks.join('\n\n')).toContain('difference-in-differences');
    expect(chunks.join('\n\n')).toContain('heterogeneous treatment effects');
  });

  it('translates selection into structured Chinese text, plain summary, and economics terms', async () => {
    const transport: AiTransport = {
      async request(_req: AiHttpRequest): Promise<AiHttpResponse> {
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translatedText: '信息不对称会引发逆向选择，最终导致高质量产品退出市场。',
                    sourceLang: 'en',
                    plainSummary: '买方分不清好坏时，好卖家会先离场。',
                    economicsTerms: [
                      {
                        term: '逆向选择',
                        original: 'Adverse Selection',
                        explanation: '交易前因信息不对称导致劣质品驱逐优质品的市场失灵现象。',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      },
    };

    const client = new AiClient({ transport });
    const plugin = new AiEconomicsTranslatorPlugin(client, async () => ({
      providerConfig: MOCK_PROVIDER,
      apiKey: 'sk-test-key',
    }));

    const res = await plugin.translateSelection(
      'Information asymmetry induces adverse selection, driving high-quality goods out of the market.',
      'zh-CN',
      undefined,
      'accessible'
    );

    expect(res.translatedText).toContain('逆向选择');
    expect(res.plainSummary).toContain('好卖家');
    expect(res.economicsTerms).toHaveLength(1);
    expect(res.economicsTerms?.[0]?.original).toBe('Adverse Selection');
    expect(res.style).toBe('accessible');
  });

  it('supports resumable full-document translation and persists cache inside each paper folder', async () => {
    let callCount = 0;
    const abortController = new AbortController();

    const transport: AiTransport = {
      async request(_req: AiHttpRequest): Promise<AiHttpResponse> {
        callCount += 1;
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: `【第 ${callCount} 次调用译文】经济学实证段落译文。`,
                },
              },
            ],
          }),
        };
      },
    };

    const client = new AiClient({ transport });
    const plugin = new AiEconomicsTranslatorPlugin(client, async () => ({
      providerConfig: MOCK_PROVIDER,
      apiKey: 'sk-test-key',
    }));

    const fullText = [
      'Paragraph A: Market for lemons introduces quality uncertainty in used cars. '.repeat(5),
      'Paragraph B: Minimum wages and employment in fast food restaurants via DID. '.repeat(5),
      'Paragraph C: Credibility revolution in empirical econometrics with IV and RDD. '.repeat(5),
    ].join('\n\n');

    const imported = await adapter.importPaper({
      title: 'Test Economics Paper',
      author: 'Test Author',
      year: 2025,
      sourceFile: {
        fileName: 'paper.md',
        sourceType: 'md',
        bytes: new TextEncoder().encode(fullText),
      },
    });

    // Run 1: abort immediately after segment 1 finishes
    const partial = await plugin.translateFullDocument(imported.meta, fullText, {
      targetLang: 'zh-CN',
      style: 'academic',
      maxChunkChars: 360,
      signal: abortController.signal,
      onSegmentDone: async (_prog, snapshot) => {
        await adapter.savePaperTranslation(imported.meta.paper_id, snapshot);
        if (snapshot.completed_segments === 1) {
          abortController.abort();
        }
      },
    });

    expect(partial.completed_segments).toBe(1);
    expect(partial.is_complete).toBe(false);
    expect(partial.total_segments).toBeGreaterThanOrEqual(3);

    // Verify translation_zh.json is stored inside the paper's own folder
    const diskPath = path.join(
      adapter.getDataRoot(),
      'papers',
      imported.meta.dir_name,
      'translation_zh.json'
    );
    const stat = await fs.stat(diskPath);
    expect(stat.isFile()).toBe(true);

    // Run 2: resume from partial cache — should NOT re-translate segment 0
    const callsBeforeResume = callCount;
    const completed = await plugin.translateFullDocument(imported.meta, fullText, {
      targetLang: 'zh-CN',
      style: 'academic',
      maxChunkChars: 360,
      existingCache: partial,
      onSegmentDone: async (_prog, snapshot) => {
        await adapter.savePaperTranslation(imported.meta.paper_id, snapshot);
      },
    });

    expect(completed.is_complete).toBe(true);
    expect(completed.completed_segments).toBe(completed.total_segments);
    expect(completed.source_fingerprint).toBe(computeTextFingerprint(fullText));
    // Only remaining segments were called
    expect(callCount - callsBeforeResume).toBe(completed.total_segments - 1);

    const reloaded = await adapter.readPaperTranslation(imported.meta.paper_id);
    expect(reloaded?.is_complete).toBe(true);
    expect(reloaded?.segments.length).toBe(completed.total_segments);

    await adapter.deletePaperTranslation(imported.meta.paper_id);
    expect(await adapter.readPaperTranslation(imported.meta.paper_id)).toBeNull();
  });
});
