import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EPISODE_SHARD_COUNT,
  SHOW_BUCKETS,
  type CatalogItem,
  type CatalogMap,
  type CatalogMeta,
  type EpisodeShardMap,
  type MediaType,
  type ShowBucket,
  type ShowBucketsMap,
  type ShowEpisodeRecord,
} from '../types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = path.resolve(__dirname, '../../data');
export const SHOWS_DIR = path.join(DATA_DIR, 'shows');
export const EPISODES_DIR = path.join(SHOWS_DIR, 'episodes');
export const META_PATH = path.join(SHOWS_DIR, 'meta.json');

export const WARN_FILE_SIZE_BYTES = 45 * 1024 * 1024; // 45 MB
export const MAX_FILE_SIZE_BYTES = 95 * 1024 * 1024; // 95 MB (GitHub hard limit is 100 MB)

export function getBucketPath(bucket: ShowBucket): string {
  return path.join(SHOWS_DIR, `${bucket}.json`);
}

export function getEpisodeShardPath(fileId: string): string {
  return path.join(EPISODES_DIR, `${fileId}.json`);
}

export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function createEmptyBuckets(): ShowBucketsMap {
  return {
    releasing: {},
    active: {},
    tbd: {},
    'in-development': {},
    completed: {},
  };
}

function normalizeItemKeyOrder(item: CatalogItem): CatalogItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    status: item.status,
    platform: item.platform,
    language: item.language ?? null,
    country: item.country ?? null,
    showType: item.showType ?? null,
    genres: Array.isArray(item.genres) ? item.genres : [],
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
    fileId: item.fileId ?? null,
    updatedAt: item.updatedAt,
  };
}

function normalizeEpisodeRecord(record: ShowEpisodeRecord): ShowEpisodeRecord {
  return {
    id: record.id,
    title: record.title,
    updatedAt: record.updatedAt,
    episodes: record.episodes.map((ep) => ({
      s: ep.s,
      n: ep.n,
      t: ep.t,
      d: ep.d,
    })),
  };
}

/**
 * Serializes a keyed map with deterministically sorted keys and compact
 * one-entry-per-line JSON formatting for minimal file size and clean git diffs.
 */
function serializeMapOnePerLine<T>(
  map: Record<string, T>,
  normalize: (value: T) => T,
): string {
  const keys = Object.keys(map).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (keys.length === 0) {
    return '{}\n';
  }

  const lines: string[] = ['{'];
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const value = normalize(map[key]!);
    const comma = i < keys.length - 1 ? ',' : '';
    lines.push(`${JSON.stringify(key)}:${JSON.stringify(value)}${comma}`);
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

export function serializeCatalog(catalog: CatalogMap): string {
  return serializeMapOnePerLine(catalog, normalizeItemKeyOrder);
}

export function serializeEpisodeShard(shard: EpisodeShardMap): string {
  return serializeMapOnePerLine(shard, normalizeEpisodeRecord);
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

async function readJsonMap<T>(filePath: string): Promise<Record<string, T>> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Expected JSON object in ${filePath}`);
    }
    return parsed as Record<string, T>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export async function readCatalogFile(filePath: string): Promise<CatalogMap> {
  return readJsonMap<CatalogItem>(filePath);
}

export async function readEpisodeShard(fileId: string): Promise<EpisodeShardMap> {
  return readJsonMap<ShowEpisodeRecord>(getEpisodeShardPath(fileId));
}

export async function listEpisodeShardIds(): Promise<string[]> {
  try {
    const entries = await readdir(EPISODES_DIR);
    return entries
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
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

export async function loadShowBuckets(): Promise<{
  buckets: ShowBucketsMap;
  meta: CatalogMeta | null;
}> {
  const entries = await Promise.all(
    SHOW_BUCKETS.map(async (bucket) => [bucket, await readCatalogFile(getBucketPath(bucket))] as const),
  );
  const buckets = createEmptyBuckets();
  for (const [bucket, map] of entries) {
    buckets[bucket] = map;
  }
  const meta = await readMetaFile(META_PATH);
  return { buckets, meta };
}

export function findShowInBuckets(
  buckets: ShowBucketsMap,
  key: string,
): { bucket: ShowBucket; item: CatalogItem } | null {
  for (const bucket of SHOW_BUCKETS) {
    const item = buckets[bucket][key];
    if (item) {
      return { bucket, item };
    }
  }
  return null;
}

export function upsertShowInBuckets(
  buckets: ShowBucketsMap,
  key: string,
  item: CatalogItem,
  targetBucket: ShowBucket,
): ShowBucket | null {
  let previousBucket: ShowBucket | null = null;
  for (const bucket of SHOW_BUCKETS) {
    if (bucket !== targetBucket && buckets[bucket][key]) {
      previousBucket = bucket;
      delete buckets[bucket][key];
    }
  }
  buckets[targetBucket][key] = item;
  return previousBucket;
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

export async function writeEpisodeShard(
  fileId: string,
  shard: EpisodeShardMap,
  options: { dryRun?: boolean } = {},
): Promise<{ changed: boolean; sizeBytes: number }> {
  const { dryRun = false } = options;
  const filePath = getEpisodeShardPath(fileId);
  const serialized = serializeEpisodeShard(shard);
  const sizeBytes = Buffer.byteLength(serialized, 'utf8');

  if (sizeBytes > MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `Episode shard ${fileId}.json (${formatBytes(sizeBytes)}) exceeds max safe size (${formatBytes(MAX_FILE_SIZE_BYTES)}).`,
    );
  }

  let changed = true;
  if (await fileExists(filePath)) {
    const existingRaw = await readFile(filePath, 'utf8');
    if (existingRaw === serialized) {
      changed = false;
    }
  }

  if (!dryRun && changed) {
    await mkdir(EPISODES_DIR, { recursive: true });
    await writeAtomic(filePath, serialized);
  }

  return { changed, sizeBytes };
}

export interface WriteBucketsResult {
  changed: boolean;
  meta: CatalogMeta;
  sizesBytes: Record<ShowBucket, number> & { meta: number };
  warnings: string[];
}

export async function writeShowBuckets(
  buckets: ShowBucketsMap,
  options: {
    dryRun?: boolean;
    nowSeconds?: number;
    forceMetaTouch?: boolean;
    maxSeenIds?: Partial<Record<MediaType, number>>;
  } = {},
): Promise<WriteBucketsResult> {
  const {
    dryRun = false,
    nowSeconds = Math.floor(Date.now() / 1000),
    forceMetaTouch = false,
    maxSeenIds: incomingMaxSeenIds,
  } = options;

  const serialized = {} as Record<ShowBucket, string>;
  const hashes = {} as Record<ShowBucket, string>;
  const counts = {} as Record<ShowBucket, number>;
  const sizesBytes = { meta: 0 } as Record<ShowBucket, number> & { meta: number };
  const warnings: string[] = [];

  let episodesCachedCount = 0;
  const platformCounts = new Map<string, number>();
  const showTypeCounts = new Map<string, number>();
  const genreCounts = new Map<string, number>();

  for (const bucket of SHOW_BUCKETS) {
    const map = buckets[bucket];
    const json = serializeCatalog(map);
    const size = Buffer.byteLength(json, 'utf8');

    if (size > MAX_FILE_SIZE_BYTES) {
      throw new Error(
        `shows/${bucket}.json size (${formatBytes(size)}) exceeds the safe GitHub limit of ${formatBytes(MAX_FILE_SIZE_BYTES)}`,
      );
    }
    if (size > WARN_FILE_SIZE_BYTES) {
      warnings.push(
        `Warning: shows/${bucket}.json is ${formatBytes(size)} (approaching GitHub's 50 MB warning / 100 MB hard limit).`,
      );
    }

    serialized[bucket] = json;
    hashes[bucket] = sha256(json);
    counts[bucket] = Object.keys(map).length;
    sizesBytes[bucket] = size;

    for (const item of Object.values(map)) {
      if (item.fileId !== null) {
        episodesCachedCount++;
      }
      if (item.platform) {
        platformCounts.set(item.platform, (platformCounts.get(item.platform) ?? 0) + 1);
      }
      if (item.showType) {
        showTypeCounts.set(item.showType, (showTypeCounts.get(item.showType) ?? 0) + 1);
      }
      if (Array.isArray(item.genres)) {
        for (const genre of item.genres) {
          genreCounts.set(genre, (genreCounts.get(genre) ?? 0) + 1);
        }
      }
    }
  }

  const sortCounts = (m: Map<string, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [name, count] of Array.from(m.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )) {
      out[name] = count;
    }
    return out;
  };

  const platforms = sortCounts(platformCounts);
  const showTypes = sortCounts(showTypeCounts);
  const genres = sortCounts(genreCounts);

  const existingMeta = await readMetaFile(META_PATH);
  const allFilesExist =
    (await fileExists(META_PATH)) &&
    (await Promise.all(SHOW_BUCKETS.map((b) => fileExists(getBucketPath(b))))).every(Boolean);

  // Compute monotonically non-decreasing maxSeenIds across buckets, existing meta, and incoming values
  const maxSeenIds: Partial<Record<MediaType, number>> = {
    ...(existingMeta?.maxSeenIds ?? {}),
  };
  for (const bucket of SHOW_BUCKETS) {
    for (const item of Object.values(buckets[bucket])) {
      const numericId = Number(item.id);
      if (Number.isInteger(numericId) && numericId > (maxSeenIds[item.type] ?? 0)) {
        maxSeenIds[item.type] = numericId;
      }
    }
  }
  if (incomingMaxSeenIds) {
    for (const [typeKey, val] of Object.entries(incomingMaxSeenIds)) {
      const mediaType = typeKey as MediaType;
      if (typeof val === 'number' && Number.isInteger(val) && val > (maxSeenIds[mediaType] ?? 0)) {
        maxSeenIds[mediaType] = val;
      }
    }
  }

  const maxSeenIdsChanged =
    !existingMeta?.maxSeenIds ||
    JSON.stringify(existingMeta.maxSeenIds) !== JSON.stringify(maxSeenIds);

  const hashesChanged =
    !allFilesExist ||
    !existingMeta ||
    existingMeta.shardCount !== EPISODE_SHARD_COUNT ||
    existingMeta.episodesCachedCount !== episodesCachedCount ||
    !existingMeta.platforms ||
    !existingMeta.showTypes ||
    !existingMeta.genres ||
    maxSeenIdsChanged ||
    SHOW_BUCKETS.some((bucket) => existingMeta.hashes?.[bucket] !== hashes[bucket]);

  const changed = hashesChanged || forceMetaTouch;

  const meta: CatalogMeta = changed
    ? {
        lastSyncedAt: nowSeconds,
        shardCount: EPISODE_SHARD_COUNT,
        counts,
        hashes,
        episodesCachedCount,
        platforms,
        showTypes,
        genres,
        maxSeenIds,
      }
    : existingMeta!;

  const metaJson = serializeMeta(meta);
  sizesBytes.meta = Buffer.byteLength(metaJson, 'utf8');

  if (!dryRun && changed) {
    await mkdir(SHOWS_DIR, { recursive: true });
    await Promise.all([
      ...SHOW_BUCKETS.map((bucket) => writeAtomic(getBucketPath(bucket), serialized[bucket])),
      writeAtomic(META_PATH, metaJson),
    ]);
  }

  return {
    changed,
    meta,
    sizesBytes,
    warnings,
  };
}
