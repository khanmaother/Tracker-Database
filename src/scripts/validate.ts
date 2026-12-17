import { readFile } from 'node:fs/promises';
import {
  formatBytes,
  getBucketPath,
  getEpisodeShardPath,
  listEpisodeShardIds,
  MAX_FILE_SIZE_BYTES,
  META_PATH,
  sha256,
  WARN_FILE_SIZE_BYTES,
} from '../lib/storage.js';
import {
  EPISODE_SHARD_COUNT,
  getShowBucket,
  isItemStatus,
  isMediaType,
  makeItemKey,
  SHOW_BUCKETS,
  type CatalogItem,
  type CatalogMap,
  type CatalogMeta,
  type EpisodeShardMap,
  type ShowBucket,
} from '../types.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const FILE_ID_REGEX = /^\d{3}$/;
const MAX_ERRORS_TO_PRINT = 25;

function validateItem(
  key: string,
  raw: unknown,
  actualBucket: ShowBucket,
  errors: string[],
  referencedEpisodes: Map<string, Set<string>>,
): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`[${actualBucket}] Key "${key}" is not an object.`);
    return;
  }

  const item = raw as Partial<CatalogItem>;

  if (typeof item.id !== 'string' || item.id.trim() === '') {
    errors.push(`[${actualBucket}] "${key}": missing/invalid string "id".`);
  }

  if (!isMediaType(item.type)) {
    errors.push(`[${actualBucket}] "${key}": invalid "type" (${String(item.type)}).`);
  } else if (typeof item.id === 'string') {
    const expectedKey = makeItemKey(item.type, item.id);
    if (key !== expectedKey) {
      errors.push(`[${actualBucket}] Key "${key}" does not match expected "${expectedKey}".`);
    }
  }

  if (typeof item.title !== 'string' || item.title.trim() === '') {
    errors.push(`[${actualBucket}] "${key}": missing/empty "title".`);
  }

  if (!isItemStatus(item.status)) {
    errors.push(`[${actualBucket}] "${key}": invalid "status" (${String(item.status)}).`);
  } else if (item.nextRelease !== undefined) {
    const expectedBucket = getShowBucket({
      status: item.status,
      nextRelease: item.nextRelease,
    });
    if (actualBucket !== expectedBucket) {
      errors.push(
        `[${actualBucket}] "${key}" belongs in "${expectedBucket}.json" (status=${item.status}, hasNextRelease=${item.nextRelease !== null}).`,
      );
    }
  }

  if (item.platform !== null && typeof item.platform !== 'string') {
    errors.push(`[${actualBucket}] "${key}": "platform" must be string or null.`);
  }

  if (item.language !== null && typeof item.language !== 'string') {
    errors.push(`[${actualBucket}] "${key}": "language" must be string or null.`);
  }

  if (item.country !== null && typeof item.country !== 'string') {
    errors.push(`[${actualBucket}] "${key}": "country" must be string or null.`);
  }

  if (item.showType !== null && typeof item.showType !== 'string') {
    errors.push(`[${actualBucket}] "${key}": "showType" must be string or null.`);
  }

  if (!Array.isArray(item.genres) || !item.genres.every((g) => typeof g === 'string')) {
    errors.push(`[${actualBucket}] "${key}": "genres" must be string[].`);
  }

  if (item.image !== null && typeof item.image !== 'string') {
    errors.push(`[${actualBucket}] "${key}": "image" must be string or null.`);
  }

  if (item.fileId !== null) {
    if (typeof item.fileId !== 'string' || !FILE_ID_REGEX.test(item.fileId)) {
      errors.push(`[${actualBucket}] "${key}": "fileId" must be 3-digit shard string or null.`);
    } else {
      let set = referencedEpisodes.get(item.fileId);
      if (!set) {
        set = new Set<string>();
        referencedEpisodes.set(item.fileId, set);
      }
      set.add(key);
    }
  }

  if (typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt) || item.updatedAt < 0) {
    errors.push(`[${actualBucket}] "${key}": invalid numeric "updatedAt".`);
  }

  if (item.nextRelease !== null) {
    const nr = item.nextRelease;
    if (!nr || typeof nr !== 'object' || Array.isArray(nr)) {
      errors.push(`[${actualBucket}] "${key}": "nextRelease" must be object or null.`);
    } else {
      if (nr.season !== null && typeof nr.season !== 'number') {
        errors.push(`[${actualBucket}] "${key}": nextRelease.season must be number or null.`);
      }
      if (nr.number !== null && typeof nr.number !== 'number') {
        errors.push(`[${actualBucket}] "${key}": nextRelease.number must be number or null.`);
      }
      if (typeof nr.title !== 'string' || nr.title.trim() === '') {
        errors.push(`[${actualBucket}] "${key}": nextRelease.title must be non-empty string.`);
      }
      if (typeof nr.date !== 'string' || !ISO_DATE_REGEX.test(nr.date)) {
        errors.push(`[${actualBucket}] "${key}": nextRelease.date must match YYYY-MM-DD.`);
      }
      if (nr.timestamp !== null && typeof nr.timestamp !== 'string') {
        errors.push(`[${actualBucket}] "${key}": nextRelease.timestamp must be string or null.`);
      }
    }
  }
}

async function main(): Promise<void> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const metaRaw = await readFile(META_PATH, 'utf8');
  const meta = JSON.parse(metaRaw) as CatalogMeta;
  const metaBytes = Buffer.byteLength(metaRaw, 'utf8');

  const seenKeys = new Map<string, ShowBucket>();
  const referencedEpisodes = new Map<string, Set<string>>();
  const actualCounts = {} as Record<ShowBucket, number>;
  const actualSizes = {} as Record<ShowBucket, number>;
  let actualEpisodesCached = 0;

  for (const bucket of SHOW_BUCKETS) {
    const raw = await readFile(getBucketPath(bucket), 'utf8');
    const bytes = Buffer.byteLength(raw, 'utf8');
    actualSizes[bucket] = bytes;

    if (bytes > MAX_FILE_SIZE_BYTES) {
      errors.push(
        `shows/${bucket}.json (${formatBytes(bytes)}) exceeds max safe size (${formatBytes(MAX_FILE_SIZE_BYTES)}).`,
      );
    } else if (bytes > WARN_FILE_SIZE_BYTES) {
      warnings.push(
        `shows/${bucket}.json (${formatBytes(bytes)}) is approaching GitHub's 50 MB warning threshold.`,
      );
    }

    const parsed = JSON.parse(raw) as CatalogMap;
    const entries = Object.entries(parsed);
    actualCounts[bucket] = entries.length;

    for (const [key, value] of entries) {
      const existingBucket = seenKeys.get(key);
      if (existingBucket) {
        errors.push(`Duplicate key "${key}" found in both "${existingBucket}" and "${bucket}".`);
      } else {
        seenKeys.set(key, bucket);
      }

      validateItem(key, value, bucket, errors, referencedEpisodes);
      if (value && typeof value === 'object' && value.fileId !== null) {
        actualEpisodesCached++;
      }
    }

    const hash = sha256(raw);
    if (meta.counts?.[bucket] !== entries.length) {
      errors.push(
        `meta.json counts.${bucket} (${meta.counts?.[bucket]}) !== actual (${entries.length}).`,
      );
    }
    if (meta.hashes?.[bucket] !== hash) {
      errors.push(`meta.json hashes.${bucket} does not match shows/${bucket}.json SHA-256.`);
    }
  }

  if (meta.shardCount !== EPISODE_SHARD_COUNT) {
    errors.push(`meta.json shardCount (${meta.shardCount}) !== expected (${EPISODE_SHARD_COUNT}).`);
  }
  if (meta.episodesCachedCount !== actualEpisodesCached) {
    errors.push(
      `meta.json episodesCachedCount (${meta.episodesCachedCount}) !== actual (${actualEpisodesCached}).`,
    );
  }
  if (!meta.platforms || typeof meta.platforms !== 'object' || Array.isArray(meta.platforms)) {
    errors.push('meta.json is missing valid "platforms" summary map.');
  }
  if (!meta.showTypes || typeof meta.showTypes !== 'object' || Array.isArray(meta.showTypes)) {
    errors.push('meta.json is missing valid "showTypes" summary map.');
  }
  if (!meta.genres || typeof meta.genres !== 'object' || Array.isArray(meta.genres)) {
    errors.push('meta.json is missing valid "genres" summary map.');
  }
  if (!meta.maxSeenIds || typeof meta.maxSeenIds !== 'object' || Array.isArray(meta.maxSeenIds)) {
    errors.push('meta.json is missing valid "maxSeenIds" map.');
  }

  // Validate episode shard files and cross-check every referenced fileId
  const shardIdsOnDisk = await listEpisodeShardIds();
  const shardSetOnDisk = new Set(shardIdsOnDisk);
  let totalShardBytes = 0;
  let totalEpisodeRecords = 0;
  let totalEpisodesCount = 0;

  for (const [fileId, expectedKeys] of referencedEpisodes.entries()) {
    if (!shardSetOnDisk.has(fileId)) {
      errors.push(
        `Referenced episode shard data/shows/episodes/${fileId}.json is missing (${expectedKeys.size} show(s) reference it).`,
      );
    }
  }

  for (const fileId of shardIdsOnDisk) {
    const raw = await readFile(getEpisodeShardPath(fileId), 'utf8');
    const bytes = Buffer.byteLength(raw, 'utf8');
    totalShardBytes += bytes;

    if (bytes > MAX_FILE_SIZE_BYTES) {
      errors.push(
        `episodes/${fileId}.json (${formatBytes(bytes)}) exceeds max safe size (${formatBytes(MAX_FILE_SIZE_BYTES)}).`,
      );
    }

    const shard = JSON.parse(raw) as EpisodeShardMap;
    const expectedKeys = referencedEpisodes.get(fileId);
    if (expectedKeys) {
      for (const key of expectedKeys) {
        if (!shard[key]) {
          errors.push(`episodes/${fileId}.json is missing referenced show "${key}".`);
        }
      }
    }

    for (const [key, record] of Object.entries(shard)) {
      totalEpisodeRecords++;
      if (!record || typeof record !== 'object' || !Array.isArray(record.episodes)) {
        errors.push(`episodes/${fileId}.json "${key}" has invalid episode record.`);
        continue;
      }
      if (record.episodes.length === 0) {
        errors.push(`episodes/${fileId}.json "${key}" has empty episodes array (should not be cached).`);
      }
      totalEpisodesCount += record.episodes.length;
      for (const ep of record.episodes) {
        if (typeof ep.t !== 'string' || ep.t.trim() === '') {
          errors.push(`episodes/${fileId}.json "${key}" has episode with invalid title.`);
          break;
        }
        if (ep.d !== null && (typeof ep.d !== 'string' || !ISO_DATE_REGEX.test(ep.d))) {
          errors.push(`episodes/${fileId}.json "${key}" has episode with invalid date "${String(ep.d)}".`);
          break;
        }
      }
    }
  }

  for (const warning of warnings) {
    console.warn(`[validate] WARNING: ${warning}`);
  }

  if (errors.length > 0) {
    console.error(`[validate] FAILED with ${errors.length} error(s):`);
    for (const err of errors.slice(0, MAX_ERRORS_TO_PRINT)) {
      console.error(`  - ${err}`);
    }
    if (errors.length > MAX_ERRORS_TO_PRINT) {
      console.error(`  ... and ${errors.length - MAX_ERRORS_TO_PRINT} more.`);
    }
    process.exit(1);
  }

  console.log(
    [
      '[validate] PASSED',
      ...SHOW_BUCKETS.map(
        (b) =>
          `  shows/${b}.json:${' '.repeat(Math.max(1, 16 - b.length))}${actualCounts[b]} items (${formatBytes(actualSizes[b])})`,
      ),
      `  shows/meta.json:      ${formatBytes(metaBytes)} (lastSyncedAt=${meta.lastSyncedAt})`,
      `  episodes shards:      ${shardIdsOnDisk.length} files, ${totalEpisodeRecords} shows, ${totalEpisodesCount} episodes (${formatBytes(totalShardBytes)})`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[validate] Fatal error:', err);
  process.exit(1);
});
