import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_ECONOMICS_GLOSSARY,
  type AiProviderConfig,
  type AiProviderId,
  type AiTaskType,
  type ConnectionTestResult,
  type GlossaryEntry,
  type SanitizedPaperNotePackage,
} from '@anti-economic/core';
import { getDesktopApi, isOfflineBlockedError } from '../services/desktop-api.js';
import '../styles/m5-pages.css';
import type {
  AppPageProps,
  ExtensionStatusSnapshot,
  UpdateCheckResult,
} from '../types/ipc.js';

interface ModelChoice {
  id: string;
  desc: string;
}

interface ProviderPreset {
  id: string;
  label: string;
  provider: AiProviderId;
  baseUrl: string;
  model: string;
  needsKey: boolean;
  recommendedModels: readonly ModelChoice[];
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'preset_deepseek',
    label: 'DeepSeek 官方',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'deepseek-flash', desc: 'V4.1-Flash 主力（推荐：快且省钱，1M 上下文，适合全文翻译/笔记）' },
      { id: 'deepseek-v4-pro', desc: 'V4-Pro 深度推理（适合深度批判点评/每 6 篇演进报告）' },
    ],
  },
  {
    id: 'preset_gemini',
    label: 'Google Gemini (AI Studio)',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-3.8-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'gemini-3.8-flash', desc: '主流高速均衡（推荐：性价比高，适合日常精读与翻译）' },
      { id: 'gemini-3.5-flash-lite', desc: '极速轻量版（超低成本、高并发全文分段翻译）' },
      { id: 'gemini-4-hydrogen', desc: 'Gemini 4 通用主力（强长文综合分析）' },
      { id: 'gemini-4-argon', desc: 'Gemini 4 进阶推理（深度批判与知识连线）' },
      { id: 'gemini-4-carbon', desc: 'Gemini 4 旗舰推理（复杂理论/计量推导分析）' },
    ],
  },
  {
    id: 'preset_qwen',
    label: '通义千问 Qwen (阿里云百炼)',
    provider: 'openai_compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'qwen3.8-flash', desc: '高速高性价比（推荐：中文经济学表达自然、省钱）' },
      { id: 'qwen3.7-plus', desc: '进阶均衡版（兼顾速度与学术深度）' },
      { id: 'qwen4-max', desc: '通义旗舰模型（复杂论文精读与报告点评）' },
    ],
  },
  {
    id: 'preset_zhipu',
    label: '智谱 GLM (BigModel)',
    provider: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'glm-5.3-flash', desc: '高速主力（推荐：响应快，适合划词与全文翻译）' },
      { id: 'glm-5.3', desc: '1M 长上下文深度思考版' },
      { id: 'glm-5.4', desc: '智谱最新旗舰模型' },
      { id: 'glm-4.7-flash', desc: '轻量经济版' },
    ],
  },
  {
    id: 'preset_kimi',
    label: 'Kimi Moonshot (月之暗面)',
    provider: 'openai_compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'k3.2-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'k3.2-flash', desc: '1M 超长上下文高速版（推荐：长篇中文/英文论文通读）' },
      { id: 'kimi-k3.1-pro', desc: '旗舰深度思考版（适合 6 篇演进报告与专题综述）' },
      { id: 'kimi-k2.5', desc: '经典稳定长文本版' },
    ],
  },
  {
    id: 'preset_doubao',
    label: '豆包 Doubao (火山方舟)',
    provider: 'openai_compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-0-lite-260215',
    needsKey: true,
    recommendedModels: [
      { id: 'doubao-seed-2-0-lite-260215', desc: '豆包 2.0 轻量主力（推荐：快且便宜）' },
      { id: 'doubao-seed-2-0-pro-260215', desc: '豆包 2.0 专业旗舰版（深度推理）' },
      { id: 'doubao-seed-1-6-flash-250828', desc: '豆包 1.6 极速版' },
    ],
  },
  {
    id: 'preset_siliconflow',
    label: '硅基流动 SiliconFlow (聚合平台)',
    provider: 'openai_compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    needsKey: true,
    recommendedModels: [
      { id: 'deepseek-ai/DeepSeek-V3', desc: '托管 DeepSeek 通用模型（也可点下方拉取全站模型）' },
      { id: 'Qwen/Qwen3-32B', desc: '开源 Qwen3-32B 高性价比模型' },
    ],
  },
  {
    id: 'preset_openai',
    label: 'OpenAI 官方',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5-main-mini',
    needsKey: true,
    recommendedModels: [
      { id: 'gpt-5-main-mini', desc: '轻快高性价比（推荐：日常翻译与笔记参照）' },
      { id: 'gpt-5-main', desc: 'GPT-5 通用主力' },
      { id: 'gpt-5-thinking', desc: 'GPT-5 深度思考版（复杂经济学论证分析）' },
      { id: 'gpt-6.3-astra', desc: '旗舰重度研究分析模型' },
    ],
  },
  {
    id: 'preset_anthropic',
    label: 'Anthropic Claude',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-6',
    needsKey: true,
    recommendedModels: [
      { id: 'claude-sonnet-5-6', desc: '速度与学术文笔最佳平衡（推荐）' },
      { id: 'claude-haiku-5-5', desc: '极速低延迟版（适合高频划词/分段翻译）' },
      { id: 'claude-opus-5-6', desc: '旗舰深度批判与长文研究模型' },
    ],
  },
  {
    id: 'preset_openrouter',
    label: 'OpenRouter (多模型聚合)',
    provider: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-flash',
    needsKey: true,
    recommendedModels: [
      { id: 'deepseek/deepseek-flash', desc: 'DeepSeek Flash 聚合通道' },
      { id: 'google/gemini-3.8-flash', desc: 'Gemini 3.8 Flash 聚合通道' },
      { id: 'anthropic/claude-sonnet-5-6', desc: 'Claude Sonnet 5.6 聚合通道' },
    ],
  },
  {
    id: 'preset_lmstudio',
    label: 'LM Studio (本地回环)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    needsKey: false,
    recommendedModels: [{ id: 'local-model', desc: '点击下方“拉取可用模型”自动探测已加载的本地模型' }],
  },
  {
    id: 'preset_ollama',
    label: '本地 Ollama (零费用离线)',
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3:8b',
    needsKey: false,
    recommendedModels: [
      { id: 'qwen3:8b', desc: '本地中文均衡推荐（8GB 显存友好）' },
      { id: 'deepseek-r1:8b', desc: '本地深度思考推理模型' },
      { id: 'qwen2.5:7b', desc: '轻量流畅本地模型' },
    ],
  },
];

function findMatchingPreset(provider: AiProviderId, baseUrl: string): ProviderPreset | null {
  const normalizedUrl = baseUrl.trim().toLowerCase();
  const byUrl = PROVIDER_PRESETS.find(
    (p) => p.provider === provider && normalizedUrl.includes(new URL(p.baseUrl).hostname.toLowerCase())
  );
  if (byUrl) return byUrl;
  return PROVIDER_PRESETS.find((p) => p.provider === provider) ?? null;
}

const DATA_DIR_MODE_LABEL: Record<string, string> = {
  default: '系统默认应用数据目录',
  portable: '便携目录模式 (portable-data)',
  custom: '用户自定义迁移目录',
};

const AI_TASK_ROUTE_ITEMS: ReadonlyArray<{
  taskType: AiTaskType;
  label: string;
  hint: string;
}> = [
  {
    taskType: 'selection_translate',
    label: '划词翻译与术语点拨',
    hint: '低 Token 速译，建议轻量高速模型（如 Flash / Mini）',
  },
  {
    taskType: 'paragraph_translate',
    label: '段落 / 单页 / 全文翻译',
    hint: '逐段上下文翻译，建议高性价比主力模型',
  },
  {
    taskType: 'single_paper_feedback',
    label: '单篇 6 栏 AI 参照点评',
    hint: '独立提炼 6 栏结构化笔记，建议长文理解较强的模型',
  },
  {
    taskType: 'rolling_batch',
    label: '每 6 篇滚动演进报告',
    hint: '跨期演进对比与文献推荐，建议深度推理模型',
  },
  {
    taskType: 'knowledge_clusters',
    label: '知识主题簇聚类',
    hint: '归纳子领域脉络与分歧，建议中大型推理模型',
  },
  {
    taskType: 'period_review',
    label: '周/月/年学术成长点评',
    hint: '统计归纳与客观改进建议，通用主力模型即可',
  },
  {
    taskType: 'page_vision_parse',
    label: '图像/表格/公式按需视觉解析',
    hint: '推荐路由到支持多模态视觉的轻量模型（如 Gemini Flash、Qwen-VL、GPT-4o-mini 或本地 Ollama 视觉模型），专治乱码 PDF 与博弈矩阵/曲线图',
  },
];

function isCustomOrOverriddenGlossaryEntry(entry: GlossaryEntry): boolean {
  const key = entry.term_en.trim().toLowerCase();
  const builtin = BUILTIN_ECONOMICS_GLOSSARY.find(
    (b) => b.term_en.trim().toLowerCase() === key
  );
  if (!builtin) return true;
  return (
    builtin.term_zh.trim() !== entry.term_zh.trim() ||
    (builtin.domain ?? '').trim() !== (entry.domain ?? '').trim() ||
    (builtin.note ?? '').trim() !== (entry.note ?? '').trim()
  );
}

export const SettingsPage: React.FC<AppPageProps> = ({ bootstrap, onRefreshState }) => {
  const api = getDesktopApi();
  const { config, papers } = bootstrap;

  const [providers, setProviders] = useState<AiProviderConfig[]>(config.ai_providers);
  const [selectedId, setSelectedId] = useState<string | null>(
    config.selected_ai_config_id ?? config.ai_providers[0]?.id ?? null
  );
  const [keyMasks, setKeyMasks] = useState<Record<string, string>>({});

  // Editing form state for active provider
  const [editingId, setEditingId] = useState<string | null>(
    config.selected_ai_config_id ?? config.ai_providers[0]?.id ?? null
  );
  const [draftLabel, setDraftLabel] = useState('');
  const [draftProvider, setDraftProvider] = useState<AiProviderId>('openai_compatible');
  const [draftBaseUrl, setDraftBaseUrl] = useState('https://api.deepseek.com/v1');
  const [draftModel, setDraftModel] = useState('deepseek-flash');
  const [draftKeyInput, setDraftKeyInput] = useState('');
  const [customModelMode, setCustomModelMode] = useState(false);

  // Status & actions
  const [savingConfig, setSavingConfig] = useState(false);
  const [configFeedback, setConfigFeedback] = useState<string | null>(null);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<ConnectionTestResult | null>(null);
  const [connError, setConnError] = useState<string | null>(null);

  // Live model discovery (all protocols + Ollama)
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [probingOllama, setProbingOllama] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);

  // Data dir, icon, shortcut & updates
  const [migratingDir, setMigratingDir] = useState(false);
  const [dirFeedback, setDirFeedback] = useState<string | null>(null);
  const [updatingIcon, setUpdatingIcon] = useState(false);
  const [iconFeedback, setIconFeedback] = useState<string | null>(null);
  const [shortcutFeedback, setShortcutFeedback] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string>('0.1.0');
  const [updateFeedUrl, setUpdateFeedUrl] = useState<string>(config.update_feed_url ?? '');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Extensions
  const [extStatus, setExtStatus] = useState<ExtensionStatusSnapshot | null>(null);
  const [sharePaperId, setSharePaperId] = useState<string>(papers[0]?.paper_id ?? '');
  const [sharePreview, setSharePreview] = useState<SanitizedPaperNotePackage | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  // Task Routing (R5)
  const [taskRoutes, setTaskRoutes] = useState<Partial<Record<AiTaskType, string>>>(
    config.ai_task_routes ?? {}
  );
  const [routeFeedback, setRouteFeedback] = useState<string | null>(null);

  // Glossary & AI Cache (R5)
  const [glossaryEntries, setGlossaryEntries] = useState<GlossaryEntry[]>([]);
  const [newTermEn, setNewTermEn] = useState('');
  const [newTermZh, setNewTermZh] = useState('');
  const [newTermDomain, setNewTermDomain] = useState('econometrics');
  const [showAllGlossary, setShowAllGlossary] = useState(false);
  const [glossaryBusy, setGlossaryBusy] = useState(false);
  const [glossaryFeedback, setGlossaryFeedback] = useState<string | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheFeedback, setCacheFeedback] = useState<string | null>(null);

  const loadSecretsAndExtensions = useCallback(async () => {
    try {
      const [masks, ext] = await Promise.all([
        api.getApiKeyMasks(),
        api.getExtensionStatus(),
      ]);
      setKeyMasks(masks);
      setExtStatus(ext);
    } catch {
      // Non-fatal in minimal environments
    }
    if (typeof api.getGlossary === 'function') {
      try {
        const entries = await api.getGlossary();
        if (Array.isArray(entries)) {
          setGlossaryEntries(entries);
        }
      } catch {
        // Non-fatal in partial test mocks
      }
    }
  }, [api]);

  useEffect(() => {
    void loadSecretsAndExtensions();
    if (typeof api.getAppVersion === 'function') {
      void api
        .getAppVersion()
        .then((v) => setAppVersion(v || '0.1.0'))
        .catch(() => undefined);
    }
  }, [loadSecretsAndExtensions, api]);

  useEffect(() => {
    setProviders(config.ai_providers);
    setSelectedId(config.selected_ai_config_id ?? config.ai_providers[0]?.id ?? null);
    setUpdateFeedUrl(config.update_feed_url ?? '');
    setTaskRoutes(config.ai_task_routes ?? {});
  }, [config.ai_providers, config.selected_ai_config_id, config.update_feed_url, config.ai_task_routes]);

  const activeEditingConfig = useMemo(
    () => providers.find((p) => p.id === editingId) ?? null,
    [providers, editingId]
  );

  // Sync draft fields ONLY when switching which provider config is being edited,
  // so toggling unrelated settings (offline mode, task routing) never wipes unsaved edits or pasted API keys.
  const lastSyncedEditingIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeEditingConfig) {
      lastSyncedEditingIdRef.current = null;
      return;
    }
    if (lastSyncedEditingIdRef.current !== activeEditingConfig.id) {
      lastSyncedEditingIdRef.current = activeEditingConfig.id;
      setDraftLabel(activeEditingConfig.label);
      setDraftProvider(activeEditingConfig.provider);
      setDraftBaseUrl(activeEditingConfig.baseUrl);
      setDraftModel(activeEditingConfig.model);
      setDraftKeyInput('');
      setCustomModelMode(false);
      setFetchedModels([]);
    }
  }, [activeEditingConfig]);

  useEffect(() => {
    if (!sharePaperId && papers[0]?.paper_id) {
      setSharePaperId(papers[0].paper_id);
    }
  }, [papers, sharePaperId]);

  const handleApplyPreset = async (preset: ProviderPreset) => {
    const newId = `ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newConfig: AiProviderConfig = {
      id: newId,
      provider: preset.provider,
      label: preset.label,
      baseUrl: preset.baseUrl,
      model: preset.model,
      ...(preset.needsKey ? { apiKeyRef: `key_${newId}` } : {}),
    };
    const nextProviders = [...providers, newConfig];
    setSavingConfig(true);
    setConfigFeedback(null);
    try {
      await api.updateAppConfig({
        ai_providers: nextProviders,
        selected_ai_config_id: newId,
      });
      await onRefreshState();
      setProviders(nextProviders);
      setSelectedId(newId);
      setEditingId(newId);
      setDraftLabel(newConfig.label);
      setDraftProvider(newConfig.provider);
      setDraftBaseUrl(newConfig.baseUrl);
      setDraftModel(newConfig.model);
      setDraftKeyInput('');
      setConfigFeedback(`已添加并选中「${preset.label}」配置。`);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSelectActiveProvider = async (id: string) => {
    setSelectedId(id);
    setEditingId(id);
    await api.updateAppConfig({ selected_ai_config_id: id });
    await onRefreshState();
  };

  const handleDeleteProvider = async (id: string) => {
    const target = providers.find((p) => p.id === id);
    const nextProviders = providers.filter((p) => p.id !== id);
    const nextSelected =
      selectedId === id ? (nextProviders[0]?.id ?? null) : selectedId;
    const nextRoutes: Partial<Record<AiTaskType, string>> = {};
    for (const [taskKey, routeId] of Object.entries(taskRoutes)) {
      if (routeId && routeId !== id) {
        nextRoutes[taskKey as AiTaskType] = routeId;
      }
    }
    if (target?.apiKeyRef) {
      await api.deleteApiKey(target.apiKeyRef);
    }
    await api.updateAppConfig({
      ai_providers: nextProviders,
      selected_ai_config_id: nextSelected,
      ai_task_routes: nextRoutes,
    });
    setTaskRoutes(nextRoutes);
    await onRefreshState();
    await loadSecretsAndExtensions();
    if (editingId === id) {
      setEditingId(nextSelected);
    }
    setConfigFeedback('已移除该模型配置及关联加密密钥。');
  };

  const handleSaveProviderDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setConfigFeedback(null);
    setConnError(null);
    try {
      const targetId = editingId ?? `ai_${Date.now()}`;
      const existing = providers.find((p) => p.id === targetId);
      const needsKeyRef =
        draftProvider !== 'ollama' || Boolean(existing?.apiKeyRef) || draftKeyInput.trim().length > 0;
      const keyRef = existing?.apiKeyRef ?? (needsKeyRef ? `key_${targetId}` : undefined);

      const updatedItem: AiProviderConfig = {
        id: targetId,
        provider: draftProvider,
        label: draftLabel.trim() || draftProvider,
        baseUrl: draftBaseUrl.trim(),
        model: draftModel.trim(),
        ...(keyRef ? { apiKeyRef: keyRef } : {}),
      };

      const nextProviders = existing
        ? providers.map((p) => (p.id === targetId ? updatedItem : p))
        : [...providers, updatedItem];

      if (draftKeyInput.trim() && keyRef) {
        await api.saveApiKey(keyRef, draftKeyInput.trim());
        setDraftKeyInput('');
      }

      await api.updateAppConfig({
        ai_providers: nextProviders,
        selected_ai_config_id: selectedId ?? targetId,
      });
      await onRefreshState();
      const freshMasks = await api.getApiKeyMasks().catch(() => keyMasks);
      setKeyMasks(freshMasks);
      await loadSecretsAndExtensions();
      setProviders(nextProviders);
      setSelectedId(selectedId ?? targetId);
      setEditingId(targetId);

      const hasBoundKey = Boolean(keyRef && freshMasks[keyRef]);
      if (draftProvider !== 'ollama' && !hasBoundKey) {
        setConfigFeedback(
          '模型参数已保存，但当前配置尚未绑定 API Key！请在下方输入框粘贴有效 API Key 后点击「加密保存密钥」或再次点击「保存模型配置」。'
        );
      } else {
        setConfigFeedback(
          hasBoundKey && keyRef
            ? `模型参数与加密密钥已保存（当前掩码：${freshMasks[keyRef]}，明文绝不写入配置文件）。`
            : '模型参数已保存。'
        );
      }
    } catch (err) {
      setConfigFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveKeyOnly = async () => {
    const trimmed = draftKeyInput.trim();
    if (!trimmed) return;
    setSavingConfig(true);
    setConfigFeedback(null);
    setConnError(null);
    try {
      const targetId = editingId ?? `ai_${Date.now()}`;
      const existing = providers.find((p) => p.id === targetId);
      const keyRef = existing?.apiKeyRef ?? `key_${targetId}`;

      const savedMask = await api.saveApiKey(keyRef, trimmed);
      setDraftKeyInput('');

      const updatedItem: AiProviderConfig = existing
        ? { ...existing, apiKeyRef: keyRef }
        : {
            id: targetId,
            provider: draftProvider,
            label: draftLabel.trim() || draftProvider,
            baseUrl: draftBaseUrl.trim(),
            model: draftModel.trim(),
            apiKeyRef: keyRef,
          };

      const nextProviders = existing
        ? providers.map((p) => (p.id === targetId ? updatedItem : p))
        : [...providers, updatedItem];

      await api.updateAppConfig({
        ai_providers: nextProviders,
        selected_ai_config_id: selectedId ?? targetId,
      });
      await onRefreshState();
      setProviders(nextProviders);
      setSelectedId(selectedId ?? targetId);
      setEditingId(targetId);
      await loadSecretsAndExtensions();
      setConfigFeedback(
        `API Key 已通过系统 safeStorage 加密保存并绑定至「${updatedItem.label}」（当前掩码：${savedMask.mask}）。`
      );
    } catch (err) {
      setConfigFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteKey = async (keyRef: string) => {
    await api.deleteApiKey(keyRef);
    await loadSecretsAndExtensions();
    setConfigFeedback('已删除该配置的加密 API Key。');
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setConnResult(null);
    setConnError(null);
    try {
      const targetConfig: AiProviderConfig = {
        id: editingId ?? 'test_probe',
        provider: draftProvider,
        label: draftLabel.trim() || draftProvider,
        baseUrl: draftBaseUrl.trim(),
        model: draftModel.trim(),
        ...(activeEditingConfig?.apiKeyRef ? { apiKeyRef: activeEditingConfig.apiKeyRef } : {}),
      };
      const result = await api.testAiConnection({
        config: targetConfig,
        overrideApiKey: draftKeyInput.trim() || undefined,
      });
      setConnResult(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnError(
        isOfflineBlockedError(err)
          ? `离线模式拦截：${msg}`
          : msg
      );
    } finally {
      setTestingConn(false);
    }
  };

  const handleDetectOllamaModels = async () => {
    setProbingOllama(true);
    setConnError(null);
    try {
      const models = await api.listOllamaModels(draftBaseUrl.trim() || undefined);
      setOllamaModels(models);
      setFetchedModels(models);
      if (models.length > 0 && !models.includes(draftModel)) {
        setDraftModel(models[0]!);
      }
      setConfigFeedback(`检测到 ${models.length} 个本地 Ollama 模型。`);
    } catch (err) {
      setConnError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbingOllama(false);
    }
  };

  const handleFetchProviderModels = async () => {
    setFetchingModels(true);
    setConnError(null);
    setConfigFeedback(null);
    try {
      const targetConfig: AiProviderConfig = {
        id: editingId ?? 'probe_models',
        provider: draftProvider,
        label: draftLabel.trim() || draftProvider,
        baseUrl: draftBaseUrl.trim(),
        model: draftModel.trim(),
        ...(activeEditingConfig?.apiKeyRef ? { apiKeyRef: activeEditingConfig.apiKeyRef } : {}),
      };
      const models =
        draftProvider === 'ollama'
          ? await api.listOllamaModels(draftBaseUrl.trim() || undefined)
          : typeof api.listProviderModels === 'function'
            ? await api.listProviderModels({
                config: targetConfig,
                overrideApiKey: draftKeyInput.trim() || undefined,
              })
            : [];
      setFetchedModels(models);
      if (draftProvider === 'ollama') {
        setOllamaModels(models);
      }
      if (models.length > 0) {
        if (!models.includes(draftModel)) {
          setDraftModel(models[0]!);
          setCustomModelMode(false);
        }
        setConfigFeedback(`已从接口实时拉取到 ${models.length} 个可用模型，可在下拉列表中直接选择。`);
      } else {
        setConfigFeedback('接口未返回模型列表，可继续使用下方内置精选推荐或手动输入 Model ID。');
      }
    } catch (err) {
      setConnError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const matchedPreset = useMemo(
    () => findMatchingPreset(draftProvider, draftBaseUrl),
    [draftProvider, draftBaseUrl]
  );

  const recommendedModelList = matchedPreset?.recommendedModels ?? [];
  const knownModelIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of fetchedModels) set.add(m);
    for (const m of recommendedModelList) set.add(m.id);
    return set;
  }, [fetchedModels, recommendedModelList]);

  const isCustomModelSelected = customModelMode || (Boolean(draftModel) && !knownModelIds.has(draftModel));

  const configQueueRef = useRef<Promise<void>>(Promise.resolve());

  const enqueueConfigUpdate = useCallback(
    (patch: Parameters<typeof api.updateAppConfig>[0]) => {
      const next = configQueueRef.current.then(async () => {
        await api.updateAppConfig(patch);
        await onRefreshState();
      });
      configQueueRef.current = next.catch(() => undefined);
      return next;
    },
    [api, onRefreshState]
  );

  const handleToggleOfflineMode = async (checked: boolean) => {
    await enqueueConfigUpdate({ offline_mode: checked });
  };

  const handleToggleAutoRolling = async (checked: boolean) => {
    await enqueueConfigUpdate({ auto_trigger_rolling_report: checked });
  };

  const handleChangeTaskRoute = async (taskType: AiTaskType, providerId: string) => {
    const nextRoutes: Partial<Record<AiTaskType, string>> = { ...taskRoutes };
    if (!providerId) {
      delete nextRoutes[taskType];
    } else {
      nextRoutes[taskType] = providerId;
    }
    setTaskRoutes(nextRoutes);
    setRouteFeedback(null);
    try {
      await enqueueConfigUpdate({ ai_task_routes: nextRoutes });
      const routeMeta = AI_TASK_ROUTE_ITEMS.find((item) => item.taskType === taskType);
      const targetLabel = providerId
        ? (providers.find((p) => p.id === providerId)?.label ?? providerId)
        : '跟随默认模型';
      setRouteFeedback(`已保存「${routeMeta?.label ?? taskType}」路由 → ${targetLabel}。`);
    } catch (err) {
      setRouteFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  const customGlossaryEntries = useMemo(
    () => glossaryEntries.filter((entry) => isCustomOrOverriddenGlossaryEntry(entry)),
    [glossaryEntries]
  );

  const handleAddGlossaryEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const termEn = newTermEn.trim();
    const termZh = newTermZh.trim();
    const domain = newTermDomain.trim();
    if (!termEn || !termZh) {
      setGlossaryFeedback('请填写英文术语和中文标准译法。');
      return;
    }
    if (typeof api.saveGlossary !== 'function') {
      setGlossaryFeedback('当前环境未挂载术语表持久化接口。');
      return;
    }
    setGlossaryBusy(true);
    setGlossaryFeedback(null);
    try {
      const nextEntry: GlossaryEntry = {
        term_en: termEn,
        term_zh: termZh,
        ...(domain ? { domain } : {}),
      };
      const nextList = [
        ...glossaryEntries.filter(
          (item) => item.term_en.trim().toLowerCase() !== termEn.toLowerCase()
        ),
        nextEntry,
      ];
      const saved = await api.saveGlossary(nextList);
      setGlossaryEntries(saved);
      setNewTermEn('');
      setNewTermZh('');
      setGlossaryFeedback(`已保存术语「${termEn} = ${termZh}」，翻译与分析时将自动按需注入。`);
    } catch (err) {
      setGlossaryFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setGlossaryBusy(false);
    }
  };

  const handleRemoveGlossaryEntry = async (termEn: string) => {
    if (typeof api.saveGlossary !== 'function') return;
    setGlossaryBusy(true);
    setGlossaryFeedback(null);
    try {
      const nextList = glossaryEntries.filter(
        (item) => item.term_en.trim().toLowerCase() !== termEn.trim().toLowerCase()
      );
      const saved = await api.saveGlossary(nextList);
      setGlossaryEntries(saved);
      setGlossaryFeedback(`已移除自定义术语「${termEn}」。`);
    } catch (err) {
      setGlossaryFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setGlossaryBusy(false);
    }
  };

  const handleClearAiCache = async () => {
    if (typeof api.clearAiCache !== 'function') {
      setCacheFeedback('当前环境未挂载 AI 缓存管理接口。');
      return;
    }
    setCacheBusy(true);
    setCacheFeedback(null);
    try {
      await api.clearAiCache();
      setCacheFeedback('已清空本地 AI 结果缓存（ai_cache.json），下次请求将重新生成。');
    } catch (err) {
      setCacheFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setCacheBusy(false);
    }
  };

  const handleMigrateDataDir = async () => {
    setMigratingDir(true);
    setDirFeedback(null);
    try {
      const res = await api.pickAndMigrateDataDir();
      if (res.canceled) {
        setDirFeedback('已取消数据目录迁移。');
        return;
      }
      await onRefreshState();
      setDirFeedback(`已成功迁移并切换至新目录：${res.dataRoot}`);
    } catch (err) {
      setDirFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setMigratingDir(false);
    }
  };

  const handlePickCustomIcon = async () => {
    setUpdatingIcon(true);
    setIconFeedback(null);
    try {
      const res = await api.pickAndSetCustomIcon();
      if (res.canceled) {
        setIconFeedback('已取消图标替换。');
        return;
      }
      await onRefreshState();
      setIconFeedback('自定义图标已生效并保存至本地数据目录。');
    } catch (err) {
      setIconFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingIcon(false);
    }
  };

  const handleResetIcon = async () => {
    setUpdatingIcon(true);
    setIconFeedback(null);
    try {
      await api.resetCustomIcon();
      await onRefreshState();
      setIconFeedback('已恢复默认白底蓝字 econ 图标。');
    } catch (err) {
      setIconFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingIcon(false);
    }
  };

  const handleExportSanitizedPreview = async () => {
    if (!sharePaperId) return;
    setShareError(null);
    try {
      const pkg = await api.exportSanitizedNotePackage(sharePaperId);
      setSharePreview(pkg);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateDesktopShortcut = async () => {
    setShortcutFeedback(null);
    if (typeof api.createDesktopShortcut !== 'function') {
      setShortcutFeedback('当前环境未挂载桌面快捷方式接口。');
      return;
    }
    try {
      const res = await api.createDesktopShortcut();
      setShortcutFeedback(res.message);
    } catch (err) {
      setShortcutFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveUpdateFeed = async () => {
    await enqueueConfigUpdate({ update_feed_url: updateFeedUrl.trim() });
    setUpdateError(null);
    setUpdateResult({
      currentVersion: appVersion,
      latestVersion: appVersion,
      hasUpdate: false,
      message: '已保存更新源地址，随时可点击“检查更新”同步最新版本。',
    });
  };

  const handleCheckForUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    setUpdateResult(null);
    try {
      if (updateFeedUrl.trim() !== (config.update_feed_url ?? '').trim()) {
        await enqueueConfigUpdate({ update_feed_url: updateFeedUrl.trim() });
      }
      if (typeof api.checkForUpdates !== 'function') {
        throw new Error('当前环境未挂载在线检查更新接口。');
      }
      const res = await api.checkForUpdates(updateFeedUrl.trim());
      setUpdateResult(res);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const activeKeyRef = activeEditingConfig?.apiKeyRef;
  const activeKeyMask = activeKeyRef ? keyMasks[activeKeyRef] : undefined;

  return (
    <div className="m5-page" data-testid="settings-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">系统设置（AI 多协议、安全存储与本地数据管理）</h1>
          <p className="page-subtitle">
            支持 Gemini / OpenAI 兼容 / Anthropic Claude / 本地 Ollama；密钥经 Electron safeStorage 加密保存。
          </p>
        </div>
        <span className={`status-pill ${config.offline_mode ? 'amber' : 'sage'}`}>
          {config.offline_mode ? '当前：纯离线模式' : '当前：标准联网模式'}
        </span>
      </div>

      <div className="settings-grid">
        {/* 1. 消费级网页会员 vs 官方 API 说明 + 快速预设添加 */}
        <section className="paper-card settings-section-full" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>多协议 AI 模型配置与快捷预设</span>
          </div>

          <div className="m5-alert info" data-testid="settings-consumer-vs-api-note">
            <strong>为什么消费级网页会员（如 Gemini Pro / ChatGPT Plus / Claude Pro）不可直连？</strong>
            <div style={{ marginTop: 4 }}>
              网页会员仅授权官方网页端 Cookie 登录会话，不开放桌面端自动化调用；因此应用内直连需使用<strong>官方 API Key</strong>（如 Google AI Studio / DeepSeek / 通义千问 / 智谱 / Kimi / OpenAI / Anthropic）或<strong>本地 Ollama / LM Studio</strong>。若您暂不申请 API，在工作台、知识连线、发现推荐与成长报告中均可随时使用<strong>“离线提示词复制 + JSON 回填”</strong>零配置使用网页端 AI。
            </div>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
              一键添加常用模型预设：
            </div>
            <div className="provider-preset-row">
              {PROVIDER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="btn btn-sm"
                  data-testid={`add-preset-${preset.id}`}
                  disabled={savingConfig}
                  onClick={() => void handleApplyPreset(preset)}
                >
                  + {preset.label}
                </button>
              ))}
            </div>
          </div>

          {providers.length > 0 && (
            <div className="provider-list" data-testid="configured-providers-list">
              {providers.map((p) => {
                const isSelected = p.id === selectedId;
                const mask = p.apiKeyRef ? keyMasks[p.apiKeyRef] : undefined;
                return (
                  <div
                    key={p.id}
                    className={`provider-card ${isSelected ? 'selected' : ''}`}
                    data-testid={`provider-item-${p.id}`}
                  >
                    <div className="m5-toolbar-row">
                      <div>
                        <strong>{p.label}</strong>{' '}
                        <span className="status-pill indigo">{p.provider}</span>{' '}
                        {isSelected && <span className="status-pill sage">当前激活</span>}
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
                          模型：{p.model} · 地址：{p.baseUrl} · 密钥：
                          <span data-testid={`provider-mask-${p.id}`}>
                            {p.provider === 'ollama'
                              ? '本地免密钥'
                              : mask
                                ? mask
                                : '未设置'}
                          </span>
                        </div>
                      </div>
                      <div className="m5-filter-row">
                        {!isSelected && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => void handleSelectActiveProvider(p.id)}
                          >
                            设为默认
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setEditingId(p.id)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handleDeleteProvider(p.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 表单编辑与测连 */}
          <form onSubmit={handleSaveProviderDetails} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="settings-form-grid">
              <div className="form-field">
                <label htmlFor="ai-provider-type">协议类型</label>
                <select
                  id="ai-provider-type"
                  data-testid="settings-provider-select"
                  className="input-control"
                  value={draftProvider}
                  onChange={(e) => setDraftProvider(e.target.value as AiProviderId)}
                >
                  <option value="gemini">Google Gemini API</option>
                  <option value="openai_compatible">OpenAI 兼容接口</option>
                  <option value="anthropic">Anthropic Claude API</option>
                  <option value="ollama">本地 Ollama</option>
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="ai-provider-label">配置名称</label>
                <input
                  id="ai-provider-label"
                  data-testid="settings-label-input"
                  className="input-control"
                  value={draftLabel}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  placeholder="如 DeepSeek / 本地 Ollama"
                />
              </div>

              <div className="form-field">
                <label htmlFor="ai-provider-baseurl">Base URL</label>
                <input
                  id="ai-provider-baseurl"
                  data-testid="settings-baseurl-input"
                  className="input-control"
                  value={draftBaseUrl}
                  onChange={(e) => setDraftBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>

              <div className="form-field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <label htmlFor="ai-provider-model-select" style={{ margin: 0 }}>
                    选择模型 (Model ID)
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="fetch-provider-models-btn"
                    disabled={fetchingModels}
                    onClick={() => void handleFetchProviderModels()}
                    style={{ padding: '2px 8px', fontSize: 11.5 }}
                  >
                    {fetchingModels ? '拉取中...' : '拉取当前 Key 可用模型'}
                  </button>
                </div>
                <select
                  id="ai-provider-model-select"
                  data-testid="settings-model-select"
                  className="input-control"
                  value={isCustomModelSelected ? '__custom__' : draftModel}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__custom__') {
                      setCustomModelMode(true);
                    } else {
                      setCustomModelMode(false);
                      setDraftModel(val);
                    }
                  }}
                >
                  {fetchedModels.length > 0 && (
                    <optgroup label={`接口实时拉取的可用模型 (${fetchedModels.length})`}>
                      {fetchedModels.map((id) => (
                        <option key={`live-${id}`} value={id}>
                          {id}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {recommendedModelList.length > 0 && (
                    <optgroup label="2026 官方精选推荐模型">
                      {recommendedModelList.map((m) => (
                        <option key={`rec-${m.id}`} value={m.id}>
                          {m.id} — {m.desc}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="__custom__">手动输入自定义 Model ID...</option>
                </select>
                {isCustomModelSelected && (
                  <input
                    id="ai-provider-model"
                    data-testid="settings-model-input"
                    className="input-control"
                    style={{ marginTop: 6 }}
                    value={draftModel}
                    onChange={(e) => setDraftModel(e.target.value)}
                    placeholder="输入自定义模型 ID，例如 deepseek-flash / gemini-3.8-flash"
                  />
                )}
              </div>
            </div>

            {draftProvider === 'ollama' && (
              <div className="m5-filter-row">
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="detect-ollama-models-btn"
                  disabled={probingOllama}
                  onClick={() => void handleDetectOllamaModels()}
                >
                  {probingOllama ? '探测中...' : '探测本地 Ollama 模型列表'}
                </button>
                {ollamaModels.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`m5-tag-filter-chip ${draftModel === m ? 'active' : ''}`}
                    data-testid={`ollama-model-chip-${m}`}
                    onClick={() => setDraftModel(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            <div className="m5-toolbar-row">
              <div className="form-field" style={{ flex: 1, minWidth: 240 }}>
                <label htmlFor="ai-provider-apikey">
                  API Key（经 safeStorage 加密，绝不回显明文
                  {activeKeyMask ? ` · 当前掩码：${activeKeyMask}` : ''}）
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    id="ai-provider-apikey"
                    type="password"
                    data-testid="settings-apikey-input"
                    className="input-control"
                    style={{ flex: 1 }}
                    autoComplete="off"
                    value={draftKeyInput}
                    onChange={(e) => setDraftKeyInput(e.target.value)}
                    placeholder={
                      activeKeyMask
                        ? `已加密存储 (${activeKeyMask})，输入新密钥可覆盖`
                        : '输入 API Key（本地 Ollama 可留空）'
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="settings-save-key-btn"
                    disabled={!draftKeyInput.trim()}
                    onClick={() => void handleSaveKeyOnly()}
                  >
                    加密保存密钥
                  </button>
                  {activeKeyRef && activeKeyMask && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="settings-delete-key-btn"
                      onClick={() => void handleDeleteKey(activeKeyRef)}
                    >
                      清除密钥
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="m5-filter-row">
              <button
                type="submit"
                className="btn btn-primary"
                data-testid="settings-save-provider-btn"
                disabled={savingConfig}
              >
                {savingConfig ? '保存中...' : '保存模型配置'}
              </button>
              <button
                type="button"
                className="btn"
                data-testid="settings-test-connection-btn"
                disabled={testingConn}
                onClick={() => void handleTestConnection()}
              >
                {testingConn ? '测连中...' : '测试连接'}
              </button>
            </div>
          </form>

          {configFeedback && (
            <div className="m5-alert info" data-testid="settings-config-feedback">
              {configFeedback}
            </div>
          )}

          {connResult && (
            <div
              className={`m5-alert ${connResult.ok ? 'success' : 'warning'}`}
              data-testid="settings-test-conn-result"
            >
              {connResult.message}（耗时 {connResult.latencyMs} ms）
            </div>
          )}

          {connError && (
            <div className="m5-alert error" data-testid="settings-test-conn-error">
              {connError}
            </div>
          )}
        </section>

        {/* 1.5 AI 任务模型路由（Task Routing） */}
        <section
          className="paper-card settings-section-full"
          data-testid="settings-task-routing-section"
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>AI 任务模型路由（按场景降本增效）</span>
            <span className="status-pill indigo">
              {Object.values(taskRoutes).filter(Boolean).length} 项自定义路由
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            为不同精读任务分配最合适的模型：高频划词与分段翻译可用轻量 Flash 模型，每 6 篇演进与聚类可选用深度推理模型；未单独指定的任务自动跟随默认模型。
          </div>

          <div className="settings-form-grid">
            {AI_TASK_ROUTE_ITEMS.map((item) => {
              const currentVal =
                taskRoutes[item.taskType] &&
                providers.some((p) => p.id === taskRoutes[item.taskType])
                  ? taskRoutes[item.taskType]!
                  : '';
              return (
                <div key={item.taskType} className="timeline-excerpt-box">
                  <label
                    htmlFor={`task-route-${item.taskType}`}
                    style={{ display: 'block', fontWeight: 600, fontSize: 12.5, marginBottom: 4 }}
                  >
                    {item.label}
                  </label>
                  <select
                    id={`task-route-${item.taskType}`}
                    data-testid={`task-route-select-${item.taskType}`}
                    className="input-control"
                    style={{ width: '100%' }}
                    value={currentVal}
                    onChange={(e) => void handleChangeTaskRoute(item.taskType, e.target.value)}
                  >
                    <option value="">跟随默认模型</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} ({p.model})
                      </option>
                    ))}
                  </select>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                    {item.hint}
                  </div>
                </div>
              );
            })}
          </div>

          {routeFeedback && (
            <div className="m5-alert info" data-testid="settings-task-route-feedback">
              {routeFeedback}
            </div>
          )}
        </section>

        {/* 1.6 学术术语表与 AI 缓存管理（Glossary & AI Cache） */}
        <section
          className="paper-card settings-section-full"
          data-testid="settings-glossary-cache-section"
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>学术术语表与 AI 结果缓存</span>
            <div className="m5-filter-row">
              <span className="status-pill sage">
                内置 {BUILTIN_ECONOMICS_GLOSSARY.length} 条 · 自定义 {customGlossaryEntries.length} 条
              </span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="settings-clear-ai-cache-btn"
                disabled={cacheBusy}
                onClick={() => void handleClearAiCache()}
              >
                {cacheBusy ? '清空中...' : '清空 AI 结果缓存'}
              </button>
            </div>
          </div>

          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
            系统内置经济学与实证计量高频词典，仅在原文命中时紧凑注入（控制 Token 开销）；您可增补或覆盖个人专业术语，并随时清理本地确定性复用缓存。
          </div>

          <form
            onSubmit={handleAddGlossaryEntry}
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}
          >
            <div className="form-field" style={{ flex: '1 1 180px' }}>
              <label htmlFor="glossary-term-en">英文术语 (term_en)</label>
              <input
                id="glossary-term-en"
                data-testid="glossary-term-en-input"
                className="input-control"
                value={newTermEn}
                onChange={(e) => setNewTermEn(e.target.value)}
                placeholder="例如：synthetic DID / QSBS"
              />
            </div>
            <div className="form-field" style={{ flex: '1 1 180px' }}>
              <label htmlFor="glossary-term-zh">中文标准译法 (term_zh)</label>
              <input
                id="glossary-term-zh"
                data-testid="glossary-term-zh-input"
                className="input-control"
                value={newTermZh}
                onChange={(e) => setNewTermZh(e.target.value)}
                placeholder="例如：合成双重差分法"
              />
            </div>
            <div className="form-field" style={{ flex: '0 1 150px' }}>
              <label htmlFor="glossary-term-domain">学科领域 (domain)</label>
              <input
                id="glossary-term-domain"
                data-testid="glossary-term-domain-input"
                className="input-control"
                value={newTermDomain}
                onChange={(e) => setNewTermDomain(e.target.value)}
                placeholder="econometrics"
              />
            </div>
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              data-testid="glossary-add-btn"
              disabled={glossaryBusy}
            >
              {glossaryBusy ? '保存中...' : '+ 添加/覆盖术语'}
            </button>
          </form>

          {customGlossaryEntries.length > 0 ? (
            <div className="m5-filter-row" data-testid="glossary-custom-list">
              {customGlossaryEntries.map((entry) => (
                <div
                  key={entry.term_en}
                  className="timeline-excerpt-box"
                  data-testid={`glossary-custom-item-${entry.term_en}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                  }}
                >
                  <span>
                    <strong>{entry.term_en}</strong> → {entry.term_zh}
                    {entry.domain ? ` [${entry.domain}]` : ''}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`glossary-remove-btn-${entry.term_en}`}
                    disabled={glossaryBusy}
                    onClick={() => void handleRemoveGlossaryEntry(entry.term_en)}
                    style={{ padding: '1px 6px', fontSize: 11 }}
                  >
                    删除
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              暂未添加自定义术语，当前仅启用内置经济学与计量词库。
            </div>
          )}

          <div>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="glossary-toggle-all-btn"
              onClick={() => setShowAllGlossary((prev) => !prev)}
            >
              {showAllGlossary
                ? '收起全部词库明细'
                : `查看全部生效术语 (${glossaryEntries.length || BUILTIN_ECONOMICS_GLOSSARY.length} 条)`}
            </button>
            {showAllGlossary && (
              <div
                className="code-preview-box"
                data-testid="glossary-all-preview"
                style={{ marginTop: 8, maxHeight: 160 }}
              >
                {(glossaryEntries.length > 0 ? glossaryEntries : BUILTIN_ECONOMICS_GLOSSARY)
                  .map(
                    (entry) =>
                      `${entry.term_en} = ${entry.term_zh}${entry.domain ? ` (${entry.domain})` : ''}`
                  )
                  .join('\n')}
              </div>
            )}
          </div>

          {glossaryFeedback && (
            <div className="m5-alert info" data-testid="settings-glossary-feedback">
              {glossaryFeedback}
            </div>
          )}

          {cacheFeedback && (
            <div className="m5-alert success" data-testid="settings-ai-cache-feedback">
              {cacheFeedback}
            </div>
          )}
        </section>

        {/* 2. 离线/联网与滚动报告触发设置 */}
        <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>离线模式与自动报告开关</span>
          </div>

          <label className="toggle-switch-row">
            <div>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>纯离线模式 (offline_mode)</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                开启后拦截所有外部 AI 网络请求（仅允许本地回环 Ollama/LM Studio），并引导使用提示词回填。
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.offline_mode}
              data-testid="settings-offline-mode-checkbox"
              onChange={(e) => void handleToggleOfflineMode(e.target.checked)}
            />
          </label>

          <label className="toggle-switch-row">
            <div>
              <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                达成 6 篇自动触发滚动报告 (auto_trigger_rolling_report)
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                默认关闭（推荐高亮解锁后手动一键生成，避免离线或微调笔记时误耗 Token）。
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.auto_trigger_rolling_report}
              data-testid="settings-auto-rolling-checkbox"
              onChange={(e) => void handleToggleAutoRolling(e.target.checked)}
            />
          </label>
        </section>

        {/* 3. 数据目录管理与迁移 */}
        <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>数据目录与一键迁移</span>
            <span className="status-pill indigo">{config.data_dir_mode}</span>
          </div>

          <div style={{ fontSize: 13 }}>
            <div>
              <strong>存储模式：</strong>
              {DATA_DIR_MODE_LABEL[bootstrap.dataDirMode] ?? bootstrap.dataDirMode}
            </div>
            <div style={{ marginTop: 4, wordBreak: 'break-all', color: 'var(--text-secondary)' }}>
              <strong>当前路径：</strong>
              <span data-testid="settings-data-root">{bootstrap.dataRoot}</span>
            </div>
          </div>

          <div>
            <button
              type="button"
              className="btn"
              data-testid="settings-migrate-datadir-btn"
              disabled={migratingDir}
              onClick={() => void handleMigrateDataDir()}
            >
              {migratingDir ? '迁移中...' : '选择并迁移数据目录'}
            </button>
          </div>

          {dirFeedback && (
            <div className="m5-alert info" data-testid="settings-datadir-feedback">
              {dirFeedback}
            </div>
          )}
        </section>

        {/* 4. 自定义 econ 图标 */}
        <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>应用图标自定义</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div className="icon-preview-box" data-testid="settings-icon-preview">
              {bootstrap.customIconDataUrl ? (
                <img
                  src={bootstrap.customIconDataUrl}
                  alt="自定义应用图标"
                  className="econ-logo-img"
                />
              ) : (
                <span className="econ-logo-text" style={{ fontSize: 17 }}>
                  econ
                </span>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {bootstrap.customIconDataUrl
                ? '当前使用自定义图片图标（已安全存储在本地数据目录内）。'
                : '当前使用默认“白底蓝字 econ”学术徽标。'}
            </div>
          </div>

          <div className="m5-filter-row">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="settings-pick-icon-btn"
              disabled={updatingIcon}
              onClick={() => void handlePickCustomIcon()}
            >
              替换自定义图标
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="settings-reset-icon-btn"
              disabled={updatingIcon}
              onClick={() => void handleResetIcon()}
            >
              恢复默认白底蓝字 econ
            </button>
          </div>

          {iconFeedback && (
            <div className="m5-alert info" data-testid="settings-icon-feedback">
              {iconFeedback}
            </div>
          )}
        </section>

        {/* 4.5 桌面快捷方式与在线版本更新 */}
        <section className="paper-card settings-section-full" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>桌面快捷方式 & 在线版本更新</span>
            <span className="status-pill indigo">当前版本 v{appVersion}</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              绿色免安装版用户可一键在桌面生成 <strong>Anti-economic</strong> 启动图标，防止下载后找不到程序。
            </div>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="settings-create-shortcut-btn"
              onClick={() => void handleCreateDesktopShortcut()}
            >
              一键创建桌面快捷方式
            </button>
          </div>

          {shortcutFeedback && (
            <div className="m5-alert info" data-testid="settings-shortcut-feedback">
              {shortcutFeedback}
            </div>
          )}

          <div style={{ borderTop: '1px solid var(--border-hairline)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              <strong>在线同步更新：</strong>
              配置你的发布源（支持 GitHub 仓库如 <code>yourname/anti-economic</code> 或自定义 <code>latest.json</code> 地址）。你发布新版后，内测朋友点击下方「检查更新」即可获取新版安装包并无损覆盖升级（原有论文与笔记完全保留）。
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                aria-label="更新发布源地址"
                className="input-control"
                data-testid="settings-update-feed-input"
                style={{ flex: 1, minWidth: 240 }}
                value={updateFeedUrl}
                onChange={(e) => setUpdateFeedUrl(e.target.value)}
                placeholder="例如：yourname/anti-economic 或 https://example.com/latest.json"
              />
              <button
                type="button"
                className="btn btn-sm"
                data-testid="settings-save-update-feed-btn"
                onClick={() => void handleSaveUpdateFeed()}
              >
                保存更新源
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="settings-check-update-btn"
                disabled={checkingUpdate}
                onClick={() => void handleCheckForUpdates()}
              >
                {checkingUpdate ? '检查中...' : '检查更新'}
              </button>
            </div>

            {updateResult && (
              <div
                className={`m5-alert ${updateResult.hasUpdate ? 'success' : 'info'}`}
                data-testid="settings-update-result"
              >
                <div>{updateResult.message}</div>
                {updateResult.releaseNotes && (
                  <pre style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: 'inherit' }}>
                    {updateResult.releaseNotes}
                  </pre>
                )}
                {updateResult.hasUpdate && updateResult.downloadUrl && (
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="settings-download-update-btn"
                      onClick={() => void api.openSafeExternal(updateResult.downloadUrl!)}
                    >
                      下载新版 v{updateResult.latestVersion} ↗
                    </button>
                  </div>
                )}
              </div>
            )}

            {updateError && (
              <div className="m5-alert error" data-testid="settings-update-error">
                {updateError}
              </div>
            )}
          </div>
        </section>

        {/* 5. 扩展预留状态区与最小权限声明 */}
        <section className="paper-card settings-section-full" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card-section-label" style={{ marginBottom: 0 }}>
            <span>扩展接口预留状态 & 隐私安全边界声明</span>
          </div>

          <div className="timeline-excerpts-grid" data-testid="settings-extension-status">
            <div className="timeline-excerpt-box">
              <div className="timeline-excerpt-label">账号适配接口 (AuthAdapter)</div>
              <div>
                当前模式：
                <strong>
                  {extStatus?.authSession.displayName ?? '本地访客'} ({extStatus?.authSession.mode ?? 'local_guest'})
                </strong>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                当前无需登录即可完整离线使用，未来可无缝扩展云同步账号。
              </div>
            </div>

            <div className="timeline-excerpt-box">
              <div className="timeline-excerpt-label">划词翻译插件接口 (TranslatorPlugin)</div>
              <div>
                已挂载插件：{extStatus?.registeredTranslators.length ?? 0} 个
                {extStatus && extStatus.registeredTranslators.length > 0
                  ? `（${extStatus.registeredTranslators.map((t) => t.name).join('、')}）`
                  : '（已在分屏阅读器划词工具栏预留插槽）'}
              </div>
            </div>

            <div className="timeline-excerpt-box">
              <div className="timeline-excerpt-label">好友脱敏分享接口 (FriendShareAdapter)</div>
              <div>
                接口状态：{extStatus?.friendShareReady !== false ? '已就绪（自动剥离 API Key 与本机路径）' : '未就绪'}
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <select
                  aria-label="选择要脱敏导出预览的文献"
                  className="input-control"
                  style={{ height: 30, flex: 1, minWidth: 150 }}
                  value={sharePaperId}
                  onChange={(e) => setSharePaperId(e.target.value)}
                >
                  {papers.map((p) => (
                    <option key={p.paper_id} value={p.paper_id}>
                      {p.chinese_title || p.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="settings-export-sanitized-btn"
                  onClick={() => void handleExportSanitizedPreview()}
                  disabled={!sharePaperId}
                >
                  生成脱敏分享预览
                </button>
              </div>
            </div>
          </div>

          {shareError && <div className="m5-alert error">{shareError}</div>}

          {sharePreview && (
            <pre className="code-preview-box" data-testid="settings-sanitized-preview">
              {JSON.stringify(sharePreview, null, 2)}
            </pre>
          )}

          <div className="m5-alert info" data-testid="settings-permission-boundary">
            <strong>最小权限边界声明：</strong>
            Anti-economic 严格禁止申请地理位置、摄像头、麦克风、相册、蓝牙或后台全局键盘监听等无关权限；外部网址仅允许用户主动点击的 HTTP/HTTPS 官方学术链接，所有论文与笔记均以纯明文结构化文件保存在用户自选本地目录中。
          </div>
        </section>
      </div>
    </div>
  );
};
