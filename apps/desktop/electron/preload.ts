import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { AntiEconomicDesktopApi } from '../src/types/ipc.js';

// Aggregate multiple renderer flush handlers (timer + notes) so app:flush-done fires only after ALL finish
const beforeQuitFlushHandlers = new Set<() => Promise<void> | void>();
let beforeQuitListenerAttached = false;

function ensureBeforeQuitFlushListener(): void {
  if (beforeQuitListenerAttached) return;
  beforeQuitListenerAttached = true;
  ipcRenderer.on('app:request-flush', async () => {
    try {
      const handlers = Array.from(beforeQuitFlushHandlers);
      await Promise.allSettled(handlers.map((fn) => Promise.resolve().then(() => fn())));
    } finally {
      ipcRenderer.send('app:flush-done');
    }
  });
}

const api: AntiEconomicDesktopApi = {
  // Bootstrap & Config
  bootstrap: () => ipcRenderer.invoke('app:bootstrap'),
  getAppState: () => ipcRenderer.invoke('app:getState'),
  updateAppConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  updateReadingPlan: (plan) => ipcRenderer.invoke('plan:update', plan),

  // Safe Secrets
  saveApiKey: (keyRef, apiKey) => ipcRenderer.invoke('secrets:saveKey', keyRef, apiKey),
  deleteApiKey: (keyRef) => ipcRenderer.invoke('secrets:deleteKey', keyRef),
  getApiKeyMasks: () => ipcRenderer.invoke('secrets:getMasks'),

  // Library & Paper CRUD
  listPapers: () => ipcRenderer.invoke('library:list'),
  rebuildLibraryIndex: () => ipcRenderer.invoke('library:rebuildIndex'),
  getPaperBundle: (paperId) => ipcRenderer.invoke('paper:getBundle', paperId),
  markPaperOpened: (paperId) => ipcRenderer.invoke('paper:markOpened', paperId),
  importPaper: (input) => ipcRenderer.invoke('paper:import', input),
  attachSourceToPaper: (paperId, source) => ipcRenderer.invoke('paper:attachSource', paperId, source),
  readPaperSourceBytes: (paperId) => ipcRenderer.invoke('paper:readSourceBytes', paperId),
  savePaperMeta: (paperId, meta) => ipcRenderer.invoke('paper:saveMeta', paperId, meta),
  saveUserNotes: (paperId, notes) => ipcRenderer.invoke('paper:saveNotes', paperId, notes),
  saveAiRefNotes: (paperId, aiRef) => ipcRenderer.invoke('paper:saveAiRef', paperId, aiRef),
  appendReadingSessions: (paperId, newSessions, stepIncrements) =>
    ipcRenderer.invoke('paper:appendSessions', paperId, newSessions, stepIncrements),
  saveSessionsFile: (paperId, sessionsFile) =>
    ipcRenderer.invoke('paper:saveSessions', paperId, sessionsFile),
  ensureStructuredText: (paperId) =>
    ipcRenderer.invoke('paper:ensureStructuredText', paperId),
  getPaperAnnotations: (paperId) =>
    ipcRenderer.invoke('paper:getAnnotations', paperId),
  savePaperAnnotations: (paperId, annotations) =>
    ipcRenderer.invoke('paper:saveAnnotations', paperId, annotations),

  // AI Engine
  testAiConnection: (input) => ipcRenderer.invoke('ai:testConnection', input),
  listOllamaModels: (baseUrl) => ipcRenderer.invoke('ai:listOllamaModels', baseUrl),
  listProviderModels: (input) => ipcRenderer.invoke('ai:listProviderModels', input),
  generateSinglePaperFeedback: (paperId, providerConfigId, options) =>
    ipcRenderer.invoke('ai:generateSingleFeedback', paperId, providerConfigId, options),
  generateRollingBatchReport: (providerConfigId, options) =>
    ipcRenderer.invoke('ai:generateRollingBatch', providerConfigId, options),
  generateKnowledgeClusters: (providerConfigId, options) =>
    ipcRenderer.invoke('ai:generateKnowledgeClusters', providerConfigId, options),
  generatePeriodReview: (periodType, referenceDateIso, providerConfigId, options) =>
    ipcRenderer.invoke('ai:generatePeriodReview', periodType, referenceDateIso, providerConfigId, options),
  getGlossary: () => ipcRenderer.invoke('ai:getGlossary'),
  saveGlossary: (entries) => ipcRenderer.invoke('ai:saveGlossary', entries),
  clearAiCache: () => ipcRenderer.invoke('ai:clearCache'),
  getAiUsageSummary: () => ipcRenderer.invoke('ai:getUsageSummary'),
  buildFallbackPrompt: (task) => ipcRenderer.invoke('ai:buildFallbackPrompt', task),
  parseFallbackResponse: (task, rawText) =>
    ipcRenderer.invoke('ai:parseFallbackResponse', task, rawText),

  // Reports & Analytics Persistence
  listRollingBatchReports: () => ipcRenderer.invoke('reports:listRolling'),
  readKnowledgeClusters: () => ipcRenderer.invoke('reports:readKnowledgeClusters'),
  saveKnowledgeClusters: (snapshot) => ipcRenderer.invoke('reports:saveKnowledgeClusters', snapshot),
  listPeriodReports: () => ipcRenderer.invoke('reports:listPeriodReports'),
  savePeriodReport: (report) => ipcRenderer.invoke('reports:savePeriodReport', report),
  computePeriodStats: (periodType, referenceDateIso) =>
    ipcRenderer.invoke('analytics:computePeriodStats', periodType, referenceDateIso),
  listAllPaperBundles: () => ipcRenderer.invoke('analytics:listAllPaperBundles'),

  // Data Dir Migration & Custom Icon
  pickAndMigrateDataDir: () => ipcRenderer.invoke('dataDir:pickAndMigrate'),
  pickAndSetCustomIcon: () => ipcRenderer.invoke('icon:pickAndSet'),
  resetCustomIcon: () => ipcRenderer.invoke('icon:reset'),

  // System Utilities
  pickPaperFile: () => ipcRenderer.invoke('dialog:pickPaperFile'),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  openSafeExternal: (url) => ipcRenderer.invoke('shell:openSafeExternal', url),
  showNotification: (title, body) => ipcRenderer.invoke('notify:show', title, body),
  createDesktopShortcut: () => ipcRenderer.invoke('system:createDesktopShortcut'),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
  checkForUpdates: (feedUrl) => ipcRenderer.invoke('app:checkForUpdates', feedUrl),

  // Reserved Extension Interfaces
  getExtensionStatus: () => ipcRenderer.invoke('extensions:getStatus'),
  exportSanitizedNotePackage: (paperId) =>
    ipcRenderer.invoke('extensions:exportSanitizedNotePackage', paperId),

  // Translation Plugin
  translateSelection: (text, targetLang, style, providerConfigId, options) =>
    ipcRenderer.invoke('plugin:translateSelection', text, targetLang, style, providerConfigId, options),
  getPaperTranslation: (paperId) => ipcRenderer.invoke('plugin:getPaperTranslation', paperId),
  translateSinglePage: (input) => ipcRenderer.invoke('plugin:translateSinglePage', input),
  translateRange: (paperId, options) =>
    ipcRenderer.invoke('plugin:translateRange', paperId, options),
  translateFullPaper: (paperId, options) =>
    ipcRenderer.invoke('plugin:translateFullPaper', paperId, options),
  cancelFullPaperTranslation: (paperId) =>
    ipcRenderer.invoke('plugin:cancelFullPaperTranslation', paperId),
  deletePaperTranslation: (paperId) => ipcRenderer.invoke('plugin:deletePaperTranslation', paperId),
  onTranslationProgress: (handler) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { paperId: string; completedSegments: number; totalSegments: number }
    ) => {
      handler(payload);
    };
    ipcRenderer.on('plugin:translationProgress', listener);
    return () => {
      ipcRenderer.removeListener('plugin:translationProgress', listener);
    };
  },

  // Citation & Markdown / Obsidian Note Export Plugin
  exportPaperCitation: (paperId) => ipcRenderer.invoke('plugin:exportPaperCitation', paperId),
  exportPaperNotesMarkdown: (paperId, options) =>
    ipcRenderer.invoke('plugin:exportPaperNotesMarkdown', paperId, options),
  saveTextExportFile: (suggestedFileName, content, format) =>
    ipcRenderer.invoke('plugin:saveTextExportFile', suggestedFileName, content, format),

  // Document Vision Plugin
  getPaperVisionCache: (paperId) => ipcRenderer.invoke('plugin:getPaperVisionCache', paperId),
  parsePageVision: (input) => ipcRenderer.invoke('plugin:parsePageVision', input),
  deletePaperVisionCache: (paperId) => ipcRenderer.invoke('plugin:deletePaperVisionCache', paperId),

  // Whiteboard Persistence
  listWhiteboards: () => ipcRenderer.invoke('whiteboard:list'),
  readWhiteboard: (whiteboardId) => ipcRenderer.invoke('whiteboard:read', whiteboardId),
  saveWhiteboard: (doc) => ipcRenderer.invoke('whiteboard:save', doc),
  deleteWhiteboard: (whiteboardId) => ipcRenderer.invoke('whiteboard:delete', whiteboardId),

  // Lifecycle Flush Hook
  onBeforeQuitFlush: (handler) => {
    ensureBeforeQuitFlushListener();
    beforeQuitFlushHandlers.add(handler);
    return () => {
      beforeQuitFlushHandlers.delete(handler);
    };
  },
};

contextBridge.exposeInMainWorld('antiEconomic', api);
