import { loadTvFilterConfig, matchesTvFilter } from '../lib/filter.js';
import { buildNotificationCopy, FirebaseBridge } from '../lib/firebase.js';
import {
  findShowInBuckets,
  formatBytes,
  loadShowBuckets,
  readEpisodeShard,
  upsertShowInBuckets,
  writeEpisodeShard,
  writeShowBuckets,
} from '../lib/storage.js';
import type { MediaProvider } from '../providers/provider.js';
import { createProviders } from '../providers/tvmazeProvider.js';
import {
  computeEpisodeFileId,
  getShowBucket,
  isActiveStatus,
  makeItemKey,
  SHOW_BUCKETS,
  type CatalogItem,
  type EpisodeShardMap,
  type MediaType,
  type ReleaseNotificationEvent,
  type ShowBucket,
} from '../types.js';

const MAX_NEW_SHOW_INSPECTIONS_PER_RUN = 500;

interface SyncArgs {
  dryRun: boolean;
  noFirebase: boolean;
}

function parseArgs(argv: string[]): SyncArgs {
  let dryRun = false;
  let noFirebase = false;

  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--no-firebase') {
      noFirebase = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npm run sync -- [options]',
          '',
          'Options:',
          '  --dry-run      Compute diffs & notifications without writing files or mutating Firebase',
          '  --no-firebase  Skip Firestore queue ingestion and FCM push broadcasts',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return { dryRun, noFirebase };
}

function getTodayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function detectReleaseNotification(
  itemKey: string,
  previous: CatalogItem,
  updated: CatalogItem,
  todayUtc: string,
): ReleaseNotificationEvent | null {
  if (!isActiveStatus(updated.status)) {
    return null;
  }

  const newDate = updated.nextRelease?.date ?? null;
  if (!newDate || newDate < todayUtc) {
    return null;
  }

  const prevNr = previous.nextRelease;
  const nextNr = updated.nextRelease;
  const previousDate = prevNr?.date ?? null;

  if (!previousDate) {
    return {
      itemKey,
      item: updated,
      previousDate: null,
      releaseDate: newDate,
      eventType: 'announced',
    };
  }

  if (previousDate !== newDate) {
    const sameEpisode =
      prevNr?.season === nextNr?.season && prevNr?.number === nextNr?.number;
    const isReschedule = sameEpisode && previousDate >= todayUtc;

    return {
      itemKey,
      item: updated,
      previousDate: isReschedule ? previousDate : null,
      releaseDate: newDate,
      eventType: isReschedule ? 'shifted' : 'announced',
    };
  }

  return null;
}

async function cacheShowEpisodes(
  itemKey: string,
  item: CatalogItem,
  provider: MediaProvider,
  shardCache: Map<string, EpisodeShardMap>,
  dirtyShards: Set<string>,
): Promise<boolean> {
  const episodes = await provider.fetchEpisodesById(item.id);
  if (episodes === null || episodes.length === 0) {
    return false;
  }

  const fileId = computeEpisodeFileId(item.id);
  let shard = shardCache.get(fileId);
  if (!shard) {
    shard = await readEpisodeShard(fileId);
    shardCache.set(fileId, shard);
  }

  shard[itemKey] = {
    id: item.id,
    title: item.title,
    updatedAt: item.updatedAt,
    episodes,
  };
  dirtyShards.add(fileId);
  item.fileId = fileId;
  return true;
}

function shouldCacheEpisodesForItem(item: CatalogItem, targetBucket: ShowBucket): boolean {
  if (item.fileId !== null) return true;
  if (targetBucket === 'completed') return false;
  if (targetBucket === 'in-development') return item.nextRelease !== null;
  return true;
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const todayUtc = getTodayUtc();

  console.log(
    `[sync] Starting daily 5-bucket sync (date=${todayUtc}, dryRun=${args.dryRun}, noFirebase=${args.noFirebase})`,
  );

  const { buckets, meta } = await loadShowBuckets();
  const filter = await loadTvFilterConfig();
  const providers = createProviders();
  const shardCache = new Map<string, EpisodeShardMap>();
  const dirtyShards = new Set<string>();
  const updatedMaxSeenIds: Partial<Record<MediaType, number>> = {
    ...(meta?.maxSeenIds ?? {}),
  };

  let firebase: FirebaseBridge | null = null;
  if (!args.noFirebase) {
    firebase = FirebaseBridge.fromEnv();
    if (!firebase) {
      console.warn(
        '[sync] FIREBASE_SERVICE_ACCOUNT is not set — skipping Firestore queue & FCM notifications.',
      );
    }
  }

  const stats = {
    requestsIngested: 0,
    requestsEnrichedEpisodes: 0,
    requestsSkippedExisting: 0,
    requestsDeletedInvalid: 0,
    requestsFailedTransient: 0,
    deltaCandidates: 0,
    staleReleasingCandidates: 0,
    deltaUpdated: 0,
    deltaFailed: 0,
    newShowsInspected: 0,
    newShowsAdded: 0,
    newShowsFilteredOut: 0,
    episodesUpdated: 0,
    bucketTransitions: 0,
    notificationsQueued: 0,
    notificationsSent: 0,
    notificationsFailed: 0,
  };

  // Step 1: Ingest pending item requests from Firestore (also caches episodes on-demand for completed shows)
  const docIdsToDelete: string[] = [];

  if (firebase) {
    console.log('[sync] Checking Firestore requested_items queue...');
    const { valid, invalidDocIds } = await firebase.fetchPendingRequests();
    docIdsToDelete.push(...invalidDocIds);
    stats.requestsDeletedInvalid += invalidDocIds.length;

    console.log(
      `[sync] Found ${valid.length} valid request(s) and ${invalidDocIds.length} malformed doc(s).`,
    );

    for (const req of valid) {
      const key = makeItemKey(req.type, req.id);
      const provider = providers.get(req.type);
      const existing = findShowInBuckets(buckets, key);

      if (existing) {
        // On-demand episode caching for already-tracked shows (especially completed shows with fileId === null)
        if (existing.item.fileId === null && provider) {
          try {
            const cached = await cacheShowEpisodes(
              key,
              existing.item,
              provider,
              shardCache,
              dirtyShards,
            );
            if (cached) {
              stats.requestsEnrichedEpisodes++;
              stats.episodesUpdated++;
            }
            docIdsToDelete.push(req.docId);
          } catch (err) {
            stats.requestsFailedTransient++;
            console.error(
              `[sync] Transient error caching episodes for ${key} (keeping in queue): ${(err as Error).message}`,
            );
          }
        } else {
          stats.requestsSkippedExisting++;
          docIdsToDelete.push(req.docId);
        }
        continue;
      }

      if (!provider) {
        console.warn(
          `[sync] No provider registered for type "${req.type}" (doc "${req.docId}") — leaving in queue.`,
        );
        continue;
      }

      try {
        const item = await provider.fetchById(req.id);
        if (!item) {
          console.warn(
            `[sync] Requested item ${key} returned 404 — removing doc "${req.docId}" from queue.`,
          );
          stats.requestsDeletedInvalid++;
          docIdsToDelete.push(req.docId);
          continue;
        }

        const cached = await cacheShowEpisodes(key, item, provider, shardCache, dirtyShards);
        if (cached) stats.episodesUpdated++;

        const targetBucket = getShowBucket(item);
        upsertShowInBuckets(buckets, key, item, targetBucket);
        stats.requestsIngested++;
        docIdsToDelete.push(req.docId);
      } catch (err) {
        stats.requestsFailedTransient++;
        console.error(
          `[sync] Transient error ingesting request ${key} (keeping in queue): ${(err as Error).message}`,
        );
      }
    }
  }

  // Step 2: Delta-check each registered provider + roll over stale releasing.json dates
  const notifications: ReleaseNotificationEvent[] = [];

  for (const [mediaType, provider] of providers.entries()) {
    console.log(`[sync] Fetching 24h delta updates for provider "${mediaType}"...`);
    const remoteUpdates = await provider.fetchDeltaUpdates();

    const candidateMap = new Map<
      string,
      { key: string; id: string; previous: CatalogItem; sourceBucket: ShowBucket }
    >();

    // Determine highest previously seen numeric ID for brand-new show discovery
    let prevMaxId = updatedMaxSeenIds[mediaType] ?? 0;
    if (prevMaxId === 0) {
      for (const bucket of SHOW_BUCKETS) {
        for (const item of Object.values(buckets[bucket])) {
          if (item.type !== mediaType) continue;
          const n = Number(item.id);
          if (Number.isInteger(n) && n > prevMaxId) prevMaxId = n;
        }
      }
    }

    const newShowIds: number[] = [];

    for (const [remoteId, remoteUpdatedAt] of Object.entries(remoteUpdates)) {
      const key = makeItemKey(mediaType, remoteId);
      const found = findShowInBuckets(buckets, key);
      if (found) {
        if (remoteUpdatedAt > found.item.updatedAt) {
          candidateMap.set(key, {
            key,
            id: remoteId,
            previous: found.item,
            sourceBucket: found.bucket,
          });
        }
        continue;
      }

      const numericId = Number(remoteId);
      if (prevMaxId > 0 && Number.isInteger(numericId) && numericId > prevMaxId) {
        newShowIds.push(numericId);
      }
    }

    newShowIds.sort((a, b) => a - b);

    // Also refresh releasing shows whose scheduled nextRelease date has already passed
    for (const [key, item] of Object.entries(buckets.releasing)) {
      if (item.type !== mediaType) continue;
      if (item.nextRelease && item.nextRelease.date < todayUtc && !candidateMap.has(key)) {
        candidateMap.set(key, {
          key,
          id: item.id,
          previous: item,
          sourceBucket: 'releasing',
        });
        stats.staleReleasingCandidates++;
      }
    }

    const candidates = Array.from(candidateMap.values());
    stats.deltaCandidates += candidates.length;
    console.log(
      `[sync] Found ${candidates.length} tracked "${mediaType}" item(s) to refresh (including ${stats.staleReleasingCandidates} past-airdate releasing shows).`,
    );

    for (let i = 0; i < candidates.length; i++) {
      const { key, id, previous, sourceBucket } = candidates[i]!;
      try {
        const updated = await provider.fetchById(id);
        if (!updated) {
          console.warn(
            `[sync] Tracked item ${key} returned 404 during delta sync — preserving local record.`,
          );
          continue;
        }

        // Preserve existing cached episode pointer unless refreshed below
        updated.fileId = previous.fileId;

        const notification = detectReleaseNotification(key, previous, updated, todayUtc);
        if (notification) {
          notifications.push(notification);
        }

        const targetBucket = getShowBucket(updated);
        if (shouldCacheEpisodesForItem(updated, targetBucket)) {
          const cached = await cacheShowEpisodes(key, updated, provider, shardCache, dirtyShards);
          if (cached) stats.episodesUpdated++;
        }

        upsertShowInBuckets(buckets, key, updated, targetBucket);
        if (targetBucket !== sourceBucket) {
          stats.bucketTransitions++;
        }

        stats.deltaUpdated++;
      } catch (err) {
        stats.deltaFailed++;
        console.error(`[sync] Failed updating ${key}: ${(err as Error).message}`);
      }

      if ((i + 1) % 50 === 0 || i + 1 === candidates.length) {
        console.log(`[sync] Delta progress (${mediaType}): ${i + 1}/${candidates.length}`);
      }
    }

    // Step 2b: Auto-discover brand-new shows (id > prevMaxId) matching config/tv-filter.json
    if (newShowIds.length > 0) {
      const batch = newShowIds.slice(0, MAX_NEW_SHOW_INSPECTIONS_PER_RUN);
      console.log(
        `[sync] Inspecting ${batch.length} brand-new "${mediaType}" show ID(s) above #${prevMaxId} (total new=${newShowIds.length})...`,
      );

      let highestProcessedId = prevMaxId;
      for (const numericId of batch) {
        const idStr = String(numericId);
        const key = makeItemKey(mediaType, idStr);
        try {
          const newItem = await provider.fetchById(idStr);
          stats.newShowsInspected++;
          highestProcessedId = Math.max(highestProcessedId, numericId);

          if (!newItem) {
            continue;
          }

          if (filter.isActive && !matchesTvFilter(newItem, filter)) {
            stats.newShowsFilteredOut++;
            continue;
          }

          const targetBucket = getShowBucket(newItem);
          if (shouldCacheEpisodesForItem(newItem, targetBucket)) {
            const cached = await cacheShowEpisodes(key, newItem, provider, shardCache, dirtyShards);
            if (cached) stats.episodesUpdated++;
          }

          upsertShowInBuckets(buckets, key, newItem, targetBucket);
          stats.newShowsAdded++;
        } catch (err) {
          stats.deltaFailed++;
          console.error(`[sync] Failed inspecting new show ${key}: ${(err as Error).message}`);
        }
      }

      if (highestProcessedId > (updatedMaxSeenIds[mediaType] ?? 0)) {
        updatedMaxSeenIds[mediaType] = highestProcessedId;
      }
    }
  }

  stats.notificationsQueued = notifications.length;

  // Step 3: Persist modified episode shards and 5 bucket index files
  let shardsWritten = 0;
  for (const fileId of dirtyShards) {
    const shard = shardCache.get(fileId);
    if (!shard) continue;
    const res = await writeEpisodeShard(fileId, shard, { dryRun: args.dryRun });
    if (res.changed) shardsWritten++;
  }

  const writeResult = await writeShowBuckets(buckets, {
    dryRun: args.dryRun,
    forceMetaTouch: shardsWritten > 0,
    maxSeenIds: updatedMaxSeenIds,
  });
  for (const warning of writeResult.warnings) {
    console.warn(`[sync] ${warning}`);
  }

  // Step 4: Clear processed Firestore requests only after successful write
  if (firebase && docIdsToDelete.length > 0) {
    if (args.dryRun) {
      console.log(`[sync][dry-run] Would delete ${docIdsToDelete.length} processed request doc(s).`);
    } else {
      const deleted = await firebase.deleteProcessedRequests(docIdsToDelete);
      console.log(`[sync] Deleted ${deleted} processed request doc(s) from Firestore.`);
    }
  }

  // Step 5: Broadcast FCM topic notifications
  if (notifications.length > 0) {
    if (firebase) {
      const dispatch = await firebase.sendReleaseNotifications(notifications, {
        dryRun: args.dryRun,
      });
      stats.notificationsSent = dispatch.sent;
      stats.notificationsFailed = dispatch.failed;
    } else {
      for (const event of notifications) {
        const copy = buildNotificationCopy(event);
        console.log(
          `[sync][no-firebase] Notification queued for topic "${event.itemKey}": ${copy.title} — ${copy.body}`,
        );
      }
    }
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    [
      `[sync] Completed in ${elapsedSec}s (changed=${writeResult.changed}, shardsWritten=${shardsWritten}, dryRun=${args.dryRun})`,
      `  Requests:      ingested=${stats.requestsIngested}, enrichedEpisodes=${stats.requestsEnrichedEpisodes}, existing=${stats.requestsSkippedExisting}, invalid=${stats.requestsDeletedInvalid}, transientErrors=${stats.requestsFailedTransient}`,
      `  Delta sync:    candidates=${stats.deltaCandidates}, updated=${stats.deltaUpdated}, episodesUpdated=${stats.episodesUpdated}, transitions=${stats.bucketTransitions}, failed=${stats.deltaFailed}`,
      `  New shows:     inspected=${stats.newShowsInspected}, added=${stats.newShowsAdded}, filteredOut=${stats.newShowsFilteredOut}`,
      `  Notifications: queued=${stats.notificationsQueued}, sent=${stats.notificationsSent}, failed=${stats.notificationsFailed}`,
      ...SHOW_BUCKETS.map(
        (b) =>
          `  shows/${b}.json:${' '.repeat(Math.max(1, 16 - b.length))}${writeResult.meta.counts[b]} items (${formatBytes(writeResult.sizesBytes[b])})`,
      ),
      `  Episodes cached: ${writeResult.meta.episodesCachedCount} shows`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[sync] Fatal error:', err);
  process.exit(1);
});
