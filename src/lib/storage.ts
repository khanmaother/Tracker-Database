import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CatalogItem, CatalogMap, CatalogMeta } from '../types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.resolve(__dirname, '../../data');
export const ACTIVE_PATH = path.join(DATA_DIR, 'active.json');
export const COMPLETED_PATH = path.join(DATA_DIR, 'completed.json');
export const META_PATH = path.join(DATA_DIR, 'meta.json');

export const WARN_FILE_SIZE_BYTES = 45 * 1024 * 1024; // 45 MB
export const MAX_FILE_SIZE_BYTES = 95 * 1024 * 1024; // 95 MB (GitHub hard limit is 100 MB)

export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Serializes a catalog map with deterministically sorted keys and compact
 * one-entry-per-line JSON formatting. This keeps file sizes nearly identical
 * to minified JSON while keeping git diffs clean and line-oriented.
 */
export function serializeCatalog(catalog: CatalogMap): string {
  const keys = Object.keys(catalog).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (keys.length === 0) {
    return '{}\n';
  }

  const lines: string[] = ['{'];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const item = catalog[key]!;
    const normalized = normalizeItemKeyOrder(item);
    const comma = i < keys.length - 1 ? ',' : '';
    lines.push(`${JSON.stringify(key)}:${JSON.stringify(normalized)}${comma}`);
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

function normalizeItemKeyOrder(item: CatalogItem): CatalogItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    status: item.status,
    platform: item.platform,
    image: item.image,
    nextRelease: item.nextRelease
      ? {
          season: item.nextRelease.season,
          number: item.nextRelease.number,
          title: item.nextRelease.title,
          date: item.nextRelease.date,
          timestamp: item.nextRelease.timestamp,
        }
      : null,
    updatedAt: item.updatedAt,
  };
}

export function serializeMeta(meta: CatalogMeta): string {
  return `${JSON.stringify(meta, null, 2)}\n`;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function readCatalogFile(filePath: string): Promise<CatalogMap> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Expected JSON object in ${filePath}`);
    }
    return parsed as CatalogMap;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export async function readMetaFile(filePath: string = META_PATH): Promise<CatalogMeta | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as CatalogMeta;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export async function loadCatalogs(): Promise<{
  active: CatalogMap;
  completed: CatalogMap;
  meta: CatalogMeta | null;
}> {
  const [active, completed, meta] = await Promise.all([
    readCatalogFile(ACTIVE_PATH),
    readCatalogFile(COMPLETED_PATH),
    readMetaFile(META_PATH),
  ]);
  return { active, completed, meta };
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

export interface WriteCatalogsResult {
  changed: boolean;
  meta: CatalogMeta;
  sizesBytes: {
    active: number;
    completed: number;
    meta: number;
  };
  warnings: string[];
}

export async function writeCatalogs(
  active: CatalogMap,
  completed: CatalogMap,
  options: { dryRun?: boolean; nowSeconds?: number } = {},
): Promise<WriteCatalogsResult> {
  const { dryRun = false, nowSeconds = Math.floor(Date.now() / 1000) } = options;

  const activeJson = serializeCatalog(active);
  const completedJson = serializeCatalog(completed);
  const activeHash = sha256(activeJson);
  const completedHash = sha256(completedJson);

  const activeSize = Buffer.byteLength(activeJson, 'utf8');
  const completedSize = Buffer.byteLength(completedJson, 'utf8');

  const warnings: string[] = [];
  for (const [name, size] of [
    ['active.json', activeSize],
    ['completed.json', completedSize],
  ] as const) {
    if (size > MAX_FILE_SIZE_BYTES) {
      throw new Error(
        `${name} size (${formatBytes(size)}) exceeds the safe GitHub limit of ${formatBytes(MAX_FILE_SIZE_BYTES)}`,
      );
    }
    if (size > WARN_FILE_SIZE_BYTES) {
      warnings.push(
        `Warning: ${name} is ${formatBytes(size)} (approaching GitHub's 50 MB warning / 100 MB hard limit).`,
      );
    }
  }

  const existingMeta = await readMetaFile(META_PATH);
  const filesExist =
    (await fileExists(ACTIVE_PATH)) &&
    (await fileExists(COMPLETED_PATH)) &&
    (await fileExists(META_PATH));

  const changed =
    !filesExist ||
    !existingMeta ||
    existingMeta.hashes.active !== activeHash ||
    existingMeta.hashes.completed !== completedHash;

  const meta: CatalogMeta = changed
    ? {
        lastSyncedAt: nowSeconds,
        counts: {
          active: Object.keys(active).length,
          completed: Object.keys(completed).length,
        },
        hashes: {
          active: activeHash,
          completed: completedHash,
        },
      }
    : existingMeta;

  const metaJson = serializeMeta(meta);
  const metaSize = Buffer.byteLength(metaJson, 'utf8');

  if (!dryRun && changed) {
    await mkdir(DATA_DIR, { recursive: true });
    await Promise.all([
      writeAtomic(ACTIVE_PATH, activeJson),
      writeAtomic(COMPLETED_PATH, completedJson),
      writeAtomic(META_PATH, metaJson),
    ]);
  }

  return {
    changed,
    meta,
    sizesBytes: {
      active: activeSize,
      completed: completedSize,
      meta: metaSize,
    },
    warnings,
  };
}
