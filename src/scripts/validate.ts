import { readFile } from 'node:fs/promises';
import {
  ACTIVE_PATH,
  COMPLETED_PATH,
  formatBytes,
  MAX_FILE_SIZE_BYTES,
  META_PATH,
  sha256,
  WARN_FILE_SIZE_BYTES,
} from '../lib/storage.js';
import {
  isActiveStatus,
  isItemStatus,
  isMediaType,
  makeItemKey,
  type CatalogItem,
  type CatalogMap,
  type CatalogMeta,
} from '../types.js';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ERRORS_TO_PRINT = 25;

function validateItem(
  key: string,
  raw: unknown,
  expectedBucket: 'active' | 'completed',
  errors: string[],
): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`[${expectedBucket}] Key "${key}" is not an object.`);
    return;
  }

  const item = raw as Partial<CatalogItem>;

  if (typeof item.id !== 'string' || item.id.trim() === '') {
    errors.push(`[${expectedBucket}] "${key}": missing/invalid string "id".`);
  }

  if (!isMediaType(item.type)) {
    errors.push(`[${expectedBucket}] "${key}": invalid "type" (${String(item.type)}).`);
  } else if (typeof item.id === 'string') {
    const expectedKey = makeItemKey(item.type, item.id);
    if (key !== expectedKey) {
      errors.push(`[${expectedBucket}] Key "${key}" does not match expected "${expectedKey}".`);
    }
  }

  if (typeof item.title !== 'string' || item.title.trim() === '') {
    errors.push(`[${expectedBucket}] "${key}": missing/empty "title".`);
  }

  if (!isItemStatus(item.status)) {
    errors.push(`[${expectedBucket}] "${key}": invalid "status" (${String(item.status)}).`);
  } else {
    const shouldBeActive = isActiveStatus(item.status);
    if (expectedBucket === 'active' && !shouldBeActive) {
      errors.push(`[active] "${key}" has Ended status; should be in completed.json.`);
    }
    if (expectedBucket === 'completed' && shouldBeActive) {
      errors.push(`[completed] "${key}" has status "${item.status}"; should be in active.json.`);
    }
  }

  if (item.platform !== null && typeof item.platform !== 'string') {
    errors.push(`[${expectedBucket}] "${key}": "platform" must be string or null.`);
  }

  if (item.image !== null && typeof item.image !== 'string') {
    errors.push(`[${expectedBucket}] "${key}": "image" must be string or null.`);
  }

  if (typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt) || item.updatedAt < 0) {
    errors.push(`[${expectedBucket}] "${key}": invalid numeric "updatedAt".`);
  }

  if (item.nextRelease !== null) {
    const nr = item.nextRelease;
    if (!nr || typeof nr !== 'object' || Array.isArray(nr)) {
      errors.push(`[${expectedBucket}] "${key}": "nextRelease" must be object or null.`);
    } else {
      if (nr.season !== null && typeof nr.season !== 'number') {
        errors.push(`[${expectedBucket}] "${key}": nextRelease.season must be number or null.`);
      }
      if (nr.number !== null && typeof nr.number !== 'number') {
        errors.push(`[${expectedBucket}] "${key}": nextRelease.number must be number or null.`);
      }
      if (typeof nr.title !== 'string' || nr.title.trim() === '') {
        errors.push(`[${expectedBucket}] "${key}": nextRelease.title must be non-empty string.`);
      }
      if (typeof nr.date !== 'string' || !ISO_DATE_REGEX.test(nr.date)) {
        errors.push(`[${expectedBucket}] "${key}": nextRelease.date must match YYYY-MM-DD.`);
      }
      if (nr.timestamp !== null && typeof nr.timestamp !== 'string') {
        errors.push(`[${expectedBucket}] "${key}": nextRelease.timestamp must be string or null.`);
      }
    }
  }
}

async function main(): Promise<void> {
  const errors: string[] = [];
  const warnings: string[] = [];

  const [activeRaw, completedRaw, metaRaw] = await Promise.all([
    readFile(ACTIVE_PATH, 'utf8'),
    readFile(COMPLETED_PATH, 'utf8'),
    readFile(META_PATH, 'utf8'),
  ]);

  const activeBytes = Buffer.byteLength(activeRaw, 'utf8');
  const completedBytes = Buffer.byteLength(completedRaw, 'utf8');
  const metaBytes = Buffer.byteLength(metaRaw, 'utf8');

  for (const [name, size] of [
    ['active.json', activeBytes],
    ['completed.json', completedBytes],
  ] as const) {
    if (size > MAX_FILE_SIZE_BYTES) {
      errors.push(`${name} (${formatBytes(size)}) exceeds max safe size (${formatBytes(MAX_FILE_SIZE_BYTES)}).`);
    } else if (size > WARN_FILE_SIZE_BYTES) {
      warnings.push(`${name} (${formatBytes(size)}) is approaching GitHub's 50 MB warning threshold.`);
    }
  }

  const active = JSON.parse(activeRaw) as CatalogMap;
  const completed = JSON.parse(completedRaw) as CatalogMap;
  const meta = JSON.parse(metaRaw) as CatalogMeta;

  const activeKeys = new Set<string>();
  for (const [key, value] of Object.entries(active)) {
    activeKeys.add(key);
    validateItem(key, value, 'active', errors);
  }

  for (const [key, value] of Object.entries(completed)) {
    if (activeKeys.has(key)) {
      errors.push(`Duplicate key "${key}" found in both active.json and completed.json.`);
    }
    validateItem(key, value, 'completed', errors);
  }

  const actualActiveCount = Object.keys(active).length;
  const actualCompletedCount = Object.keys(completed).length;
  const actualActiveHash = sha256(activeRaw);
  const actualCompletedHash = sha256(completedRaw);

  if (meta.counts?.active !== actualActiveCount) {
    errors.push(`meta.json counts.active (${meta.counts?.active}) !== actual (${actualActiveCount}).`);
  }
  if (meta.counts?.completed !== actualCompletedCount) {
    errors.push(
      `meta.json counts.completed (${meta.counts?.completed}) !== actual (${actualCompletedCount}).`,
    );
  }
  if (meta.hashes?.active !== actualActiveHash) {
    errors.push('meta.json hashes.active does not match active.json SHA-256.');
  }
  if (meta.hashes?.completed !== actualCompletedHash) {
    errors.push('meta.json hashes.completed does not match completed.json SHA-256.');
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
      `  active.json:    ${actualActiveCount} items (${formatBytes(activeBytes)})`,
      `  completed.json: ${actualCompletedCount} items (${formatBytes(completedBytes)})`,
      `  meta.json:      ${formatBytes(metaBytes)} (lastSyncedAt=${meta.lastSyncedAt})`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[validate] Fatal error:', err);
  process.exit(1);
});
