import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ECONOMICS_PRESET_DATA,
  type DataDirMode,
  type LibraryIndex,
} from '@anti-economic/core';
import { FsStorageAdapter, type FsStorageAdapterOptions } from './fs-storage-adapter.js';

export interface ResolveDataRootOptions {
  customDir?: string | null;
  executableDir?: string | null;
  appUserDataDir: string;
  dirExists?: (dirPath: string) => boolean;
}

export interface ResolvedDataRoot {
  rootDir: string;
  mode: DataDirMode;
}

export function resolveDataRoot(options: ResolveDataRootOptions): ResolvedDataRoot {
  const custom = options.customDir?.trim();
  if (custom) {
    return {
      rootDir: path.resolve(custom),
      mode: 'custom',
    };
  }

  const checkExists = options.dirExists ?? existsSync;
  if (options.executableDir) {
    const portableDir = path.join(options.executableDir, 'portable-data');
    if (checkExists(portableDir)) {
      return {
        rootDir: path.resolve(portableDir),
        mode: 'portable',
      };
    }
  }

  return {
    rootDir: path.resolve(options.appUserDataDir, 'AntiEconomicData'),
    mode: 'default',
  };
}

export interface BootstrapUserDataOptions extends FsStorageAdapterOptions {
  seedPresets?: boolean;
  dataDirMode?: DataDirMode;
}

export interface BootstrapUserDataResult {
  adapter: FsStorageAdapter;
  index: LibraryIndex;
  seededCount: number;
}

export async function bootstrapUserData(
  rootDir: string,
  options: BootstrapUserDataOptions = {}
): Promise<BootstrapUserDataResult> {
  const adapter = new FsStorageAdapter(rootDir, {
    pdfExtractor: options.pdfExtractor,
  });
  await adapter.initialize();

  if (options.dataDirMode) {
    const cfg = await adapter.readAppConfig();
    if (cfg.data_dir_mode !== options.dataDirMode) {
      await adapter.writeAppConfig({
        ...cfg,
        data_dir_mode: options.dataDirMode,
      });
    }
  }

  let seededCount = 0;
  if (options.seedPresets !== false) {
    const existing = await adapter.listPapers();
    const existingPresetIds = new Set(
      existing
        .map((p) => p.preset_id)
        .filter((id): id is number => typeof id === 'number')
    );

    for (const preset of ECONOMICS_PRESET_DATA.reading_list) {
      if (existingPresetIds.has(preset.id)) continue;

      await adapter.importPaper({
        preset_id: preset.id,
        title: preset.title,
        chinese_title: preset.chinese_title,
        author: preset.author,
        year: preset.year,
        journal: preset.journal,
        nobel_laureate_work: preset.nobel_laureate_work,
        nobel_year: preset.nobel_year,
        is_jep_open_access: preset.is_jep_open_access,
        free_access_hint: preset.free_access_hint,
        tier: preset.tier,
        tier_code: preset.tier_code,
        math_level: preset.math_level,
        math_level_score: preset.math_level_score,
        suggested_stage: preset.suggested_stage,
        suggested_order: preset.suggested_order,
        tags: preset.tags,
        reason: preset.reason,
      });
      seededCount += 1;
    }
  }

  const index = await adapter.readLibraryIndex();
  return {
    adapter,
    index,
    seededCount,
  };
}

async function copyEntryIfExists(src: string, dest: string): Promise<void> {
  try {
    await fs.access(src);
  } catch {
    return;
  }
  await fs.cp(src, dest, { recursive: true, force: true });
}

export async function migrateDataDirectory(
  sourceRoot: string,
  targetRoot: string,
  options: FsStorageAdapterOptions = {}
): Promise<FsStorageAdapter> {
  const src = path.resolve(sourceRoot);
  const dst = path.resolve(targetRoot);
  if (src === dst) {
    return new FsStorageAdapter(dst, options);
  }

  await fs.mkdir(dst, { recursive: true });

  const entriesToCopy = [
    'app_config.json',
    'secrets.enc.json',
    'reading_plan.json',
    'library_index.json',
    'glossary.json',
    'ai_cache.json',
    'reports',
    'papers',
    'whiteboards',
  ];

  for (const name of entriesToCopy) {
    await copyEntryIfExists(path.join(src, name), path.join(dst, name));
  }

  // Also migrate any custom_icon.* asset referenced by app_config.json
  try {
    const rootEntries = await fs.readdir(src);
    for (const entry of rootEntries) {
      if (/^custom_icon\.[a-z0-9]+$/i.test(entry)) {
        await copyEntryIfExists(path.join(src, entry), path.join(dst, entry));
      }
    }
  } catch {
    // ignore optional custom icon copy failure
  }

  const targetAdapter = new FsStorageAdapter(dst, options);
  await targetAdapter.initialize();
  const cfg = await targetAdapter.readAppConfig();
  await targetAdapter.writeAppConfig({
    ...cfg,
    data_dir_mode: 'custom',
  });
  await targetAdapter.rebuildLibraryIndex();
  return targetAdapter;
}
