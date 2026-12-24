import type { AiProviderConfig, AiTaskType } from './ai.js';
import type { AnnotationColor } from './annotations.js';

export type AppLanguage = 'zh-CN' | 'en-US';
export type DataDirMode = 'default' | 'portable' | 'custom';

export type ReaderThemeId = 'shining' | 'warm_paper' | 'soft_green' | 'night_ink';
export type ReaderFontFamilyId = 'serif' | 'sans' | 'wenkai';

export interface ReaderPreferences {
  theme: ReaderThemeId;
  fontFamily: ReaderFontFamilyId;
  fontSizePx: number;
  lineHeight: number;
  highlightColor: AnnotationColor;
  showAnnotations: boolean;
}

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  theme: 'shining',
  fontFamily: 'serif',
  fontSizePx: 16,
  lineHeight: 1.8,
  highlightColor: 'butter',
  showAnnotations: true,
};

const VALID_READER_THEMES = new Set<ReaderThemeId>([
  'shining',
  'warm_paper',
  'soft_green',
  'night_ink',
]);
const VALID_READER_FONTS = new Set<ReaderFontFamilyId>(['serif', 'sans', 'wenkai']);
const VALID_HIGHLIGHT_COLORS = new Set<AnnotationColor>([
  'butter',
  'mint',
  'sky',
  'peach',
  'lavender',
]);

export function mergeReaderPreferences(
  raw?: Partial<ReaderPreferences> | null
): ReaderPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_READER_PREFERENCES };
  }
  const theme =
    raw.theme && VALID_READER_THEMES.has(raw.theme)
      ? raw.theme
      : DEFAULT_READER_PREFERENCES.theme;
  const fontFamily =
    raw.fontFamily && VALID_READER_FONTS.has(raw.fontFamily)
      ? raw.fontFamily
      : DEFAULT_READER_PREFERENCES.fontFamily;
  const fontSizePx =
    typeof raw.fontSizePx === 'number' && Number.isFinite(raw.fontSizePx)
      ? Math.min(22, Math.max(13, Math.round(raw.fontSizePx)))
      : DEFAULT_READER_PREFERENCES.fontSizePx;
  const lineHeight =
    typeof raw.lineHeight === 'number' && Number.isFinite(raw.lineHeight)
      ? Math.min(2.1, Math.max(1.5, Math.round(raw.lineHeight * 10) / 10))
      : DEFAULT_READER_PREFERENCES.lineHeight;
  const highlightColor =
    raw.highlightColor && VALID_HIGHLIGHT_COLORS.has(raw.highlightColor)
      ? raw.highlightColor
      : DEFAULT_READER_PREFERENCES.highlightColor;
  const showAnnotations =
    typeof raw.showAnnotations === 'boolean'
      ? raw.showAnnotations
      : DEFAULT_READER_PREFERENCES.showAnnotations;

  return {
    theme,
    fontFamily,
    fontSizePx,
    lineHeight,
    highlightColor,
    showAnnotations,
  };
}

export interface AppConfig {
  schema_version: string;
  language: AppLanguage;
  offline_mode: boolean;
  auto_trigger_rolling_report: boolean;
  selected_ai_config_id: string | null;
  custom_icon_rel_path: string | null;
  ai_providers: AiProviderConfig[];
  ai_task_routes?: Partial<Record<AiTaskType, string>>;
  reader_preferences?: ReaderPreferences;
  data_dir_mode: DataDirMode;
  update_feed_url?: string;
  updated_at: string;
}

export interface SecretsFile {
  schema_version: string;
  encrypted_keys: Record<string, string>;
}
