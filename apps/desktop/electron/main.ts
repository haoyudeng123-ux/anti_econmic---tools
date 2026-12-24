import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  computeTextFingerprint,
  TRANSLATION_CACHE_SCHEMA_VERSION,
  type PaperFullTranslationCache,
  type PaperParagraphTranslation,
} from '@anti-economic/core';
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { DesktopBackendService } from './ipc-handlers.js';

const IS_SMOKE_CHECK = process.argv.includes('--smoke-check');
const IS_E2E_PDF_SWITCH = process.argv.includes('--e2e-pdf-switch');
const IS_AUTOMATED_CHECK = IS_SMOKE_CHECK || IS_E2E_PDF_SWITCH;

const DENIED_PERMISSIONS = new Set<string>([
  'geolocation',
  'media',
  'mediaKeySystem',
  'midi',
  'midiSysex',
  'pointerLock',
  'fullscreen',
  'openExternal',
  'display-capture',
  'idle-detection',
  'speaker-selection',
  'keyboard-lock',
  'screen-wake-lock',
  'serial',
  'usb',
  'hid',
  'bluetooth',
  'clipboard-read',
  'local-fonts',
  'window-management',
]);

const ALLOWED_PERMISSIONS = new Set<string>(['notifications', 'clipboard-sanitized-write']);

let mainWindow: BrowserWindow | null = null;
let isQuittingAfterFlush = false;
let smokeTempDataDir: string | null = null;

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.resolve(__dirname, '..', '..', '..', 'build', 'icon.png'),
    path.resolve(process.resourcesPath ?? '', 'build', 'icon.png'),
    path.resolve(__dirname, '..', 'build', 'icon.png'),
  ];
  return candidates.find((p) => existsSync(p));
}

function setupSecurityHandlers(): void {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (DENIED_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    callback(ALLOWED_PERMISSIONS.has(permission));
  });

  defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (DENIED_PERMISSIONS.has(permission)) {
      return false;
    }
    return ALLOWED_PERMISSIONS.has(permission);
  });
}

function createMainWindow(): BrowserWindow {
  const iconPath = resolveAppIconPath();
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: !IS_AUTOMATED_CHECK,
    backgroundColor: '#FAF8F4',
    title: 'Anti-economic — 现代学术精读工作台',
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  const indexPath = path.resolve(__dirname, '..', 'dist', 'index.html');
  const allowedIndexFileUrl = pathToFileURL(indexPath).href;
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (devServerUrl && targetUrl.startsWith(devServerUrl)) {
      return;
    }
    if (targetUrl === allowedIndexFileUrl || targetUrl.startsWith(`${allowedIndexFileUrl}#`)) {
      return;
    }
    event.preventDefault();
  });

  if (devServerUrl && !IS_AUTOMATED_CHECK) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(indexPath);
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

async function waitForRendererLoad(
  win: BrowserWindow,
  timeoutMs: number,
  label: string
): Promise<void> {
  const loadError = await new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (err: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      win.webContents.removeListener('did-finish-load', onFinishLoad);
      win.webContents.removeListener('did-fail-load', onFailLoad);
      win.webContents.removeListener('render-process-gone', onProcessGone);
      resolve(err);
    };

    const timer = setTimeout(() => {
      finish(`${label} timed out waiting for renderer load`);
    }, timeoutMs);

    const onFinishLoad = () => finish(null);
    const onFailLoad = (_e: unknown, errorCode: number, errorDescription: string) =>
      finish(`did-fail-load (${errorCode}): ${errorDescription}`);
    const onProcessGone = (_e: unknown, details: { reason: string }) =>
      finish(`render-process-gone: ${details.reason}`);

    win.webContents.once('did-finish-load', onFinishLoad);
    win.webContents.once('did-fail-load', onFailLoad);
    win.webContents.once('render-process-gone', onProcessGone);
  });

  if (loadError) {
    throw new Error(loadError);
  }
}

function escapePdfLiteralString(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildSyntheticPdfBuffer(pages: Array<{ lines: string[]; width?: number; height?: number }>): Uint8Array {
  const safePages = pages.length > 0 ? pages : [{ lines: ['Synthetic PDF Document'] }];
  const objects: Array<{ id: number; body: string }> = [];
  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;
  const pageIds: number[] = [];
  let nextId = 4;

  for (const spec of safePages) {
    const width = spec.width ?? 612;
    const height = spec.height ?? 792;
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);

    const streamOps = spec.lines.map((line, lineIdx) => {
      const x = 72;
      const y = height - 72 - lineIdx * 24;
      const fontSize = lineIdx === 0 ? 16 : 13;
      return `BT /F1 ${fontSize} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdfLiteralString(line)}) Tj ET`;
    });

    const contentStream = streamOps.join('\n');
    const contentLen = Buffer.byteLength(contentStream, 'latin1');

    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${contentLen} >>\nstream\n${contentStream}\nendstream`,
    });
  }

  objects.unshift(
    { id: catalogId, body: `<< /Type /Catalog /Pages ${pagesId} 0 R >>` },
    {
      id: pagesId,
      body: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    },
    { id: fontId, body: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>` }
  );
  objects.sort((a, b) => a.id - b.id);

  const chunks: string[] = ['%PDF-1.4\n'];
  let byteOffset = Buffer.byteLength(chunks[0], 'latin1');
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets[obj.id] = byteOffset;
    const serialized = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    chunks.push(serialized);
    byteOffset += Buffer.byteLength(serialized, 'latin1');
  }

  const xrefOffset = byteOffset;
  const totalObjects = objects.length + 1;
  chunks.push(`xref\n0 ${totalObjects}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let id = 1; id < totalObjects; id += 1) {
    const off = String(offsets[id] ?? 0).padStart(10, '0');
    chunks.push(`${off} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${totalObjects} /Root ${catalogId} 0 R >>\n`);
  chunks.push(`startxref\n${xrefOffset}\n%%EOF\n`);

  return new Uint8Array(Buffer.from(chunks.join(''), 'latin1'));
}

async function pollUntil<T>(
  label: string,
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 15_000,
  intervalMs = 150
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) {
        return value;
      }
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `${label} timed out after ${timeoutMs}ms${lastErr ? `: ${String(lastErr)}` : ''}`
  );
}

async function cleanupSmokeTempDir(): Promise<void> {
  if (smokeTempDataDir) {
    await fs.rm(smokeTempDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function runSmokeCheck(win: BrowserWindow, backend: DesktopBackendService): Promise<void> {
  try {
    await backend.ensureInitialized();
    await waitForRendererLoad(win, 15_000, 'Smoke check');

    await pollUntil('OverviewPage mount', () =>
      win.webContents.executeJavaScript(`
        (() => {
          const root = document.querySelector('#root');
          const hasApi = typeof window.antiEconomic === 'object' && window.antiEconomic !== null;
          const htmlLen = root ? root.innerHTML.length : 0;
          const hasOverview = Boolean(document.querySelector('[data-testid="overview-page"]'));
          return hasApi && htmlLen > 0 && hasOverview ? true : null;
        })()
      `)
    );

    console.log('[smoke-check] PASS: Electron main, sandbox preload, and React UI mounted cleanly');
    await cleanupSmokeTempDir();
    app.exit(0);
  } catch (err) {
    console.error('[smoke-check] FAIL:', err);
    await cleanupSmokeTempDir();
    app.exit(1);
  }
}

async function runE2ePdfSwitchCheck(win: BrowserWindow, backend: DesktopBackendService): Promise<void> {
  try {
    const adapter = await backend.ensureInitialized();
    await waitForRendererLoad(win, 15_000, 'E2E PDF switch initial load');

    const pdfBytes = buildSyntheticPdfBuffer([
      {
        lines: [
          '1 Introduction',
          'Startups respond strongly to capital gains tax incentives across early stage cohorts.',
          'We assemble matched investor-startup panel records to identify causal entry responses.',
          'Our difference-in-differences estimates reveal significant increases in young firm hiring.',
        ],
      },
    ]);

    const importedBundle = await adapter.importPaper({
      title: 'E2E Synthetic PDF Switch Paper',
      chinese_title: '端到端 PDF 切换测试文献',
      author: 'E2E Verification',
      year: 2026,
      journal: 'AER',
      tier_code: 'empirical',
      tags: ['e2e', 'pdf-switch'],
      sourceFile: {
        fileName: 'e2e_synthetic_paper.pdf',
        sourceType: 'pdf',
        bytes: pdfBytes,
      },
    });

    const paperId = importedBundle.meta.paper_id;
    const paragraphs =
      importedBundle.extractedText?.paragraphs && importedBundle.extractedText.paragraphs.length > 0
        ? importedBundle.extractedText.paragraphs
        : [
            {
              index: 1,
              pageStart: 1,
              pageEnd: 1,
              blockType: 'body' as const,
              text:
                importedBundle.extractedText?.fullText ||
                'Startups respond strongly to capital gains tax incentives across early stage cohorts.',
            },
          ];

    const nowIso = new Date().toISOString();
    const paragraphTranslations: Record<number, PaperParagraphTranslation> = {};
    const segments = paragraphs.map((p, idx) => {
      const translated = `第 ${p.index} 段中文译文：初创企业对资本利得税激励表现出显著的因果进入反应。`;
      paragraphTranslations[p.index] = {
        paragraphIndex: p.index,
        source: p.text,
        translated,
        translated_at: nowIso,
        style: 'academic',
        target_lang: 'zh-CN',
        model: 'e2e-synthetic-cache',
        source_fingerprint: computeTextFingerprint(p.text),
      };
      return {
        index: idx,
        paragraphIndex: p.index,
        source: p.text,
        translated,
        model: 'e2e-synthetic-cache',
      };
    });

    const translationCache: PaperFullTranslationCache = {
      schema_version: TRANSLATION_CACHE_SCHEMA_VERSION,
      paper_id: paperId,
      target_lang: 'zh-CN',
      style: 'academic',
      provider: 'E2E-Cache',
      model: 'e2e-synthetic-cache',
      source_fingerprint: computeTextFingerprint(paragraphs.map((p) => p.text).join('\n\n')),
      translated_at: nowIso,
      total_segments: segments.length,
      completed_segments: segments.length,
      is_complete: true,
      segments,
      full_translated_text: segments.map((s) => s.translated).join('\n\n'),
      active_range: { startParagraph: 1, endParagraph: paragraphs[paragraphs.length - 1]!.index },
      translated_ranges: [
        {
          startParagraph: 1,
          endParagraph: paragraphs[paragraphs.length - 1]!.index,
          translated_at: nowIso,
        },
      ],
      paragraph_translations: paragraphTranslations,
      paragraph_variants: {
        'zh-CN::academic': paragraphTranslations,
      },
    };

    await adapter.savePaperTranslation(paperId, translationCache);

    // Reload renderer cleanly so bootstrap loads the imported paper & pre-populated translation
    const indexPath = path.resolve(__dirname, '..', 'dist', 'index.html');
    const reloadPromise = waitForRendererLoad(win, 15_000, 'E2E PDF switch reload');
    void win.loadFile(indexPath);
    await reloadPromise;

    await pollUntil('React UI mount after reload', () =>
      win.webContents.executeJavaScript(`
        (() => {
          const root = document.querySelector('#root');
          const hasApi = typeof window.antiEconomic === 'object' && window.antiEconomic !== null;
          const hasOverview = Boolean(document.querySelector('[data-testid="overview-page"]'));
          return root && root.innerHTML.length > 0 && hasApi && hasOverview ? true : null;
        })()
      `)
    );

    // Navigate to Library
    await win.webContents.executeJavaScript(`
      (() => {
        const navBtn = document.querySelector('[data-testid="nav-library"]');
        if (!navBtn) throw new Error('Missing nav-library button');
        navBtn.click();
      })()
    `);

    const openBtnSelector = `[data-testid="open-paper-btn-${paperId}"]`;
    await pollUntil('Library card mount', () =>
      win.webContents.executeJavaScript(`
        (() => {
          const lib = document.querySelector('[data-testid="library-page"]');
          const btn = document.querySelector(${JSON.stringify(openBtnSelector)});
          return lib && btn ? true : null;
        })()
      `)
    );

    // Open imported paper in Workbench
    await win.webContents.executeJavaScript(`
      (() => {
        const btn = document.querySelector(${JSON.stringify(openBtnSelector)});
        if (!btn) throw new Error('Missing open paper button');
        btn.click();
      })()
    `);

    interface CanvasCheckResult {
      width: number;
      height: number;
      nonWhitePixels: number;
      hasColorVariation: boolean;
      textContentLen: number;
      bodyBlocksCount: number;
    }

    const checkCanvasAndStructuredText = (): Promise<CanvasCheckResult | null> =>
      win.webContents.executeJavaScript(`
        (() => {
          const stageWrap = document.querySelector('[data-testid="pdf-stage-wrap"]');
          const canvas = document.querySelector('[data-testid="pdf-canvas"]');
          const textCard = document.querySelector('[data-testid="pdf-text-content"]');
          const bodySection = document.querySelector('[data-testid="structured-body-section"]');
          if (!stageWrap || !canvas || !textCard || !bodySection) return null;
          if (stageWrap.classList.contains('pdf-stage-hidden')) return null;
          if (canvas.offsetParent === null || getComputedStyle(canvas).display === 'none') return null;
          if (textCard.offsetParent === null || bodySection.offsetParent === null) return null;
          if (canvas.width <= 0 || canvas.height <= 0) return null;

          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const data = img.data;
          let nonWhitePixels = 0;
          let hasColorVariation = false;
          const r0 = data[0], g0 = data[1], b0 = data[2], a0 = data[3];
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
            if (r !== r0 || g !== g0 || b !== b0 || a !== a0) {
              hasColorVariation = true;
            }
            if (a > 0 && (r < 245 || g < 245 || b < 245)) {
              nonWhitePixels += 1;
            }
          }
          if (!hasColorVariation || nonWhitePixels < 20) return null;
          const textContentLen = (textCard.textContent || '').trim().length;
          const bodyBlocksCount = bodySection.children.length;
          if (textContentLen === 0 || bodyBlocksCount === 0) return null;

          return {
            width: canvas.width,
            height: canvas.height,
            nonWhitePixels,
            hasColorVariation,
            textContentLen,
            bodyBlocksCount,
          };
        })()
      `) as Promise<CanvasCheckResult | null>;

    const initialRender = await pollUntil(
      'Initial PDF canvas & structured text render',
      checkCanvasAndStructuredText,
      20_000,
      150
    );

    // Wait for bilingual button to be enabled, then click it
    await pollUntil('Bilingual button enabled', () =>
      win.webContents.executeJavaScript(`
        (() => {
          const btn = document.querySelector('[data-testid="reader-mode-bilingual"]');
          return btn && !btn.disabled ? true : null;
        })()
      `)
    );

    await win.webContents.executeJavaScript(`
      (() => {
        const btn = document.querySelector('[data-testid="reader-mode-bilingual"]');
        if (!btn) throw new Error('Missing reader-mode-bilingual button');
        btn.click();
      })()
    `);

    const bilingualCheck = await pollUntil('Bilingual view active with canvas mounted', () =>
      win.webContents.executeJavaScript(`
        (() => {
          const bilingual = document.querySelector('[data-testid="reader-bilingual-view"]');
          const stageWrap = document.querySelector('[data-testid="pdf-stage-wrap"]');
          const canvas = document.querySelector('[data-testid="pdf-canvas"]');
          if (!bilingual || !stageWrap || !canvas) return null;
          const hasTranslated = (bilingual.textContent || '').includes('中文译文');
          const canvasHidden = stageWrap.classList.contains('pdf-stage-hidden');
          const canvasStillMounted = document.contains(canvas) && canvas.width > 0 && canvas.height > 0;
          return hasTranslated && canvasHidden && canvasStillMounted
            ? { bilingualVisible: true, canvasStillMounted: true }
            : null;
        })()
      `)
    );

    // Switch back to original mode
    await win.webContents.executeJavaScript(`
      (() => {
        const btn = document.querySelector('[data-testid="reader-mode-original"]');
        if (!btn) throw new Error('Missing reader-mode-original button');
        btn.click();
      })()
    `);

    const restoredRender = await pollUntil(
      'Restored PDF canvas visible & non-blank after switching back to original',
      async () => {
        const bilingualGone = await win.webContents.executeJavaScript(
          `document.querySelector('[data-testid="reader-bilingual-view"]') === null`
        );
        if (!bilingualGone) return null;
        return checkCanvasAndStructuredText();
      },
      15_000,
      150
    );

    console.log(
      `[e2e-pdf-switch] PASS: paperId=${paperId}, initial=${initialRender.width}x${initialRender.height} (${initialRender.nonWhitePixels} dark px, ${initialRender.bodyBlocksCount} blocks), bilingual=${bilingualCheck.bilingualVisible}, restored=${restoredRender.width}x${restoredRender.height} (${restoredRender.nonWhitePixels} dark px)`
    );
    await cleanupSmokeTempDir();
    app.exit(0);
  } catch (err) {
    console.error('[e2e-pdf-switch] FAIL:', err);
    await cleanupSmokeTempDir();
    app.exit(1);
  }
}

async function main(): Promise<void> {
  if (IS_AUTOMATED_CHECK && !process.env.ANTI_ECONOMIC_DATA_DIR) {
    smokeTempDataDir = path.join(
      os.tmpdir(),
      `anti-economic-${IS_E2E_PDF_SWITCH ? 'e2e' : 'smoke'}-${process.pid}-${Date.now()}`
    );
    process.env.ANTI_ECONOMIC_DATA_DIR = smokeTempDataDir;
  }

  await app.whenReady();
  setupSecurityHandlers();

  const executableDir = app.isPackaged ? path.dirname(app.getPath('exe')) : null;
  const backend = new DesktopBackendService({
    appUserDataDir: app.getPath('userData'),
    executableDir,
    getMainWindow: () => mainWindow,
  });

  await backend.registerHandlers();
  await backend.ensureInitialized();

  mainWindow = createMainWindow();

  if (IS_SMOKE_CHECK) {
    await runSmokeCheck(mainWindow, backend);
    return;
  }

  if (IS_E2E_PDF_SWITCH) {
    await runE2ePdfSwitchCheck(mainWindow, backend);
    return;
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
}

app.on('before-quit', (event) => {
  if (IS_AUTOMATED_CHECK || isQuittingAfterFlush) return;
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;

  event.preventDefault();
  isQuittingAfterFlush = true;

  let finished = false;
  const finishQuit = () => {
    if (finished) return;
    finished = true;
    app.quit();
  };

  const timeout = setTimeout(finishQuit, 1500);
  ipcMain.once('app:flush-done', () => {
    clearTimeout(timeout);
    finishQuit();
  });

  try {
    win.webContents.send('app:request-flush');
  } catch {
    clearTimeout(timeout);
    finishQuit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

main().catch((err) => {
  console.error('Fatal Electron startup error:', err);
  app.exit(1);
});
