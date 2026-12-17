import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogItem } from '../types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const TV_FILTER_CONFIG_PATH = path.resolve(__dirname, '../../config/tv-filter.json');

export interface TvFilterConfig {
  description?: string;
  /** Empty array = allow all languages */
  languages: string[];
  /** Empty array = allow all ISO 3166-1 country codes */
  countries: string[];
  /** Empty array = allow all TVmaze show types (Scripted, Animation, Reality, etc.) */
  showTypes: string[];
  /** Empty array = allow all platforms */
  platforms: string[];
}

export interface CompiledTvFilter {
  config: TvFilterConfig;
  languages: Set<string>;
  countries: Set<string>;
  showTypes: Set<string>;
  platforms: Set<string>;
  isActive: boolean;
}

export async function loadTvFilterConfig(
  filePath: string = TV_FILTER_CONFIG_PATH,
): Promise<CompiledTvFilter> {
  const raw = await readFile(filePath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<TvFilterConfig>;

  const config: TvFilterConfig = {
    description: parsed.description,
    languages: Array.isArray(parsed.languages) ? parsed.languages : [],
    countries: Array.isArray(parsed.countries) ? parsed.countries : [],
    showTypes: Array.isArray(parsed.showTypes) ? parsed.showTypes : [],
    platforms: Array.isArray(parsed.platforms) ? parsed.platforms : [],
  };

  const languages = new Set(config.languages.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const countries = new Set(config.countries.map((s) => s.trim().toUpperCase()).filter(Boolean));
  const showTypes = new Set(config.showTypes.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const platforms = new Set(config.platforms.map((s) => s.trim().toLowerCase()).filter(Boolean));

  return {
    config,
    languages,
    countries,
    showTypes,
    platforms,
    isActive:
      languages.size > 0 || countries.size > 0 || showTypes.size > 0 || platforms.size > 0,
  };
}

export function matchesTvFilter(
  item: Pick<CatalogItem, 'platform' | 'language' | 'country' | 'showType'>,
  filter: CompiledTvFilter,
): boolean {
  if (filter.languages.size > 0) {
    if (!item.language || !filter.languages.has(item.language.trim().toLowerCase())) {
      return false;
    }
  }

  if (filter.countries.size > 0) {
    if (!item.country || !filter.countries.has(item.country.trim().toUpperCase())) {
      return false;
    }
  }

  if (filter.showTypes.size > 0) {
    if (!item.showType || !filter.showTypes.has(item.showType.trim().toLowerCase())) {
      return false;
    }
  }

  if (filter.platforms.size > 0) {
    if (!item.platform || !filter.platforms.has(item.platform.trim().toLowerCase())) {
      return false;
    }
  }

  return true;
}
