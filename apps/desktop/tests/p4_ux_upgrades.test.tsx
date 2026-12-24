// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ECONOMICS_PRESET_DATA, type AppConfig } from '@anti-economic/core';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../src/pages/SettingsPage.js';
import { setDesktopApiForTesting } from '../src/services/desktop-api.js';
import type { AntiEconomicDesktopApi, AppBootstrapPayload } from '../src/types/ipc.js';

function createBootstrap(configOverrides: Partial<AppConfig> = {}): AppBootstrapPayload {
  const now = '2026-12-24T01:00:00.000Z';
  return {
    dataRoot: 'C:\\MockData',
    dataDirMode: 'default',
    config: {
      schema_version: '1.0.0',
      language: 'zh-CN',
      offline_mode: false,
      auto_trigger_rolling_report: false,
      selected_ai_config_id: 'ds_1',
      custom_icon_rel_path: null,
      ai_providers: [
        {
          id: 'ds_1',
          provider: 'openai_compatible',
          label: 'DeepSeek 官方',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-flash',
          apiKeyRef: 'key_ds_1',
        },
      ],
      data_dir_mode: 'default',
      update_feed_url: 'demo/anti-economic',
      updated_at: now,
      ...configOverrides,
    },
    plan: {
      id: 'default',
      title: '测试计划',
      startDate: '2026-12-01',
      endDate: '2027-03-01',
      targetPapers: 10,
      weeklyTargetMinutes: 150,
      updatedAt: now,
    },
    papers: [],
    rollingReports: [],
    presetsMeta: ECONOMICS_PRESET_DATA.meta,
    readingWorkflow: ECONOMICS_PRESET_DATA.reading_workflow,
    noteTemplate: ECONOMICS_PRESET_DATA.note_template,
    paperSources: ECONOMICS_PRESET_DATA.paper_sources,
    freshmanPitfalls: ECONOMICS_PRESET_DATA.freshman_pitfalls,
    customIconDataUrl: null,
  };
}

describe('UX Upgrades: Smart Model Selector, Desktop Shortcut & Update Checker', () => {
  afterEach(() => {
    cleanup();
    setDesktopApiForTesting(null);
  });

  it('selects models from curated dropdown, fetches live models, creates shortcut, and checks updates', async () => {
    const listProviderModels = vi.fn(async () => ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-live-new']);
    const createDesktopShortcut = vi.fn(async () => ({
      ok: true,
      shortcutPath: 'C:\\Users\\test\\Desktop\\Anti-economic.lnk',
      message: '已在桌面创建快捷方式：C:\\Users\\test\\Desktop\\Anti-economic.lnk',
    }));
    const checkForUpdates = vi.fn(async () => ({
      currentVersion: '0.1.0',
      latestVersion: '0.2.0',
      hasUpdate: true,
      releaseNotes: '新增插件与沉浸阅读模式',
      downloadUrl: 'https://github.com/demo/anti-economic/releases/tag/v0.2.0',
      message: '发现新版本 v0.2.0',
    }));
    const openSafeExternal = vi.fn(async () => undefined);

    setDesktopApiForTesting({
      getApiKeyMasks: async () => ({ key_ds_1: '****9999' }),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
      getAppVersion: async () => '0.1.0',
      listProviderModels,
      createDesktopShortcut,
      checkForUpdates,
      openSafeExternal,
      updateAppConfig: vi.fn(async (p) => ({ ...createBootstrap().config, ...p })),
    } as unknown as AntiEconomicDesktopApi);

    const bootstrap = createBootstrap();
    render(
      <SettingsPage
        bootstrap={bootstrap}
        activePage="settings"
        selectedPaperId={null}
        libraryFilter="all"
        onNavigate={() => undefined}
        onOpenPaperInWorkbench={async () => undefined}
        onRefreshState={async () => undefined}
      />
    );

    // Model dropdown defaults to deepseek-flash
    const modelSelect = screen.getByTestId('settings-model-select') as HTMLSelectElement;
    expect(modelSelect.value).toBe('deepseek-flash');

    // Fetch live models from API
    fireEvent.click(screen.getByTestId('fetch-provider-models-btn'));
    await waitFor(() => {
      expect(listProviderModels).toHaveBeenCalledTimes(1);
      expect(screen.getByText('deepseek-live-new')).toBeInTheDocument();
    });

    // Switch to custom manual input
    fireEvent.change(modelSelect, { target: { value: '__custom__' } });
    expect(screen.getByTestId('settings-model-input')).toBeInTheDocument();

    // Create desktop shortcut
    fireEvent.click(screen.getByTestId('settings-create-shortcut-btn'));
    await waitFor(() => {
      expect(createDesktopShortcut).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('settings-shortcut-feedback')).toHaveTextContent('Anti-economic.lnk');
    });

    // Check for updates
    fireEvent.click(screen.getByTestId('settings-check-update-btn'));
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledWith('demo/anti-economic');
      expect(screen.getByTestId('settings-update-result')).toHaveTextContent('发现新版本 v0.2.0');
    });

    fireEvent.click(screen.getByTestId('settings-download-update-btn'));
    expect(openSafeExternal).toHaveBeenCalledWith(
      'https://github.com/demo/anti-economic/releases/tag/v0.2.0'
    );
  });

  it('binds API key properly when clicking 加密保存密钥 before 保存模型配置 on a fresh provider', async () => {
    const savedKeys = new Map<string, string>();
    const configState = createBootstrap({
      ai_providers: [],
      selected_ai_config_id: null,
    });

    const saveApiKey = vi.fn(async (keyRef: string, apiKey: string) => {
      const mask = `****${apiKey.slice(-4)}`;
      savedKeys.set(keyRef, mask);
      return { keyRef, mask };
    });
    const updateAppConfig = vi.fn(async (patch: Partial<AppConfig>) => {
      configState.config = { ...configState.config, ...patch };
      return configState.config;
    });

    setDesktopApiForTesting({
      getApiKeyMasks: async () => Object.fromEntries(savedKeys.entries()),
      getExtensionStatus: async () => ({
        authSession: { mode: 'local_guest', userId: 'local', displayName: '本地访客' },
        friendShareReady: true,
        registeredTranslators: [],
      }),
      getAppVersion: async () => '0.1.0',
      saveApiKey,
      updateAppConfig,
    } as unknown as AntiEconomicDesktopApi);

    render(
      <SettingsPage
        bootstrap={configState}
        activePage="settings"
        selectedPaperId={null}
        libraryFilter="all"
        onNavigate={() => undefined}
        onOpenPaperInWorkbench={async () => undefined}
        onRefreshState={async () => undefined}
      />
    );

    fireEvent.change(screen.getByTestId('settings-apikey-input'), {
      target: { value: 'sk-deepseek-real-1234' },
    });
    fireEvent.click(screen.getByTestId('settings-save-key-btn'));

    await waitFor(() => {
      expect(saveApiKey).toHaveBeenCalledTimes(1);
      expect(configState.config.ai_providers).toHaveLength(1);
      expect(screen.getByTestId('settings-config-feedback')).toHaveTextContent('****1234');
    });

    const firstKeyRef = configState.config.ai_providers[0]?.apiKeyRef;
    expect(firstKeyRef).toBeTruthy();

    // Subsequent click on 保存模型配置 MUST keep the exact same provider & bound keyRef
    fireEvent.click(screen.getByTestId('settings-save-provider-btn'));
    await waitFor(() => {
      expect(configState.config.ai_providers).toHaveLength(1);
      expect(configState.config.ai_providers[0]?.apiKeyRef).toBe(firstKeyRef);
      expect(screen.getByTestId('settings-config-feedback')).toHaveTextContent('****1234');
    });
  });
});
