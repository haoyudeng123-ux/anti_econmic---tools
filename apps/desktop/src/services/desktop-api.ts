import type { AntiEconomicDesktopApi } from '../types/ipc.js';

declare global {
  interface Window {
    antiEconomic?: AntiEconomicDesktopApi;
  }
}

let testOverrideApi: AntiEconomicDesktopApi | null = null;

export function setDesktopApiForTesting(api: AntiEconomicDesktopApi | null): void {
  testOverrideApi = api;
}

export function getDesktopApi(): AntiEconomicDesktopApi {
  if (testOverrideApi) {
    return testOverrideApi;
  }
  if (typeof window !== 'undefined' && window.antiEconomic) {
    return window.antiEconomic;
  }
  throw new Error('window.antiEconomic IPC bridge is not available in the current environment.');
}

export function isOfflineBlockedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.includes('[OFFLINE_MODE_BLOCKED]') || msg.includes('OFFLINE_MODE_BLOCKED');
}
