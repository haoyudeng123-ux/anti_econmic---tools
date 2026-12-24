import type { AiProviderConfig, AiTaskType, AppConfig } from '../types/index.js';

/**
 * 按任务类型路由到对应 AI Provider 配置。
 * 优先级：explicitOverrideId -> config.ai_task_routes[taskType] -> config.selected_ai_config_id -> config.ai_providers[0]
 */
export function resolveProviderForTask(
  config: AppConfig,
  taskType: AiTaskType,
  explicitOverrideId?: string | null
): AiProviderConfig | null {
  const providers = Array.isArray(config.ai_providers) ? config.ai_providers : [];
  if (providers.length === 0) return null;

  const findById = (id?: string | null): AiProviderConfig | undefined => {
    const trimmed = id?.trim();
    if (!trimmed) return undefined;
    return providers.find((p) => p.id === trimmed);
  };

  return (
    findById(explicitOverrideId) ??
    findById(config.ai_task_routes?.[taskType]) ??
    findById(config.selected_ai_config_id) ??
    providers[0] ??
    null
  );
}
