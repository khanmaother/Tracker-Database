import { buildNotificationCopy, FirebaseBridge } from '../lib/firebase.js';
import { formatBytes, loadCatalogs, writeCatalogs } from '../lib/storage.js';
import { createProviders } from '../providers/tvmazeProvider.js';
import {
  isActiveStatus,
  makeItemKey,
  type CatalogItem,
  type ReleaseNotificationEvent,
} from '../types.js';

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

async function main(): Promise<void> {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const todayUtc = getTodayUtc();

  console.log(
    `[sync] Starting daily sync (date=${todayUtc}, dryRun=${args.dryRun}, noFirebase=${args.noFirebase})`,
  );

  const { active, completed } = await loadCatalogs();
  const providers = createProviders();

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
    requestsSkippedExisting: 0,
    requestsDeletedInvalid: 0,
    requestsFailedTransient: 0,
    deltaCandidates: 0,
    deltaUpdated: 0,
    deltaFailed: 0,
    movedToCompleted: 0,
    movedToActive: 0,
    notificationsQueued: 0,
    notificationsSent: 0,
    notificationsFailed: 0,
  };

  // Step 1: Ingest pending item requests from Firestore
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
      if (active[key] || completed[key]) {
        stats.requestsSkippedExisting++;
        docIdsToDelete.push(req.docId);
        continue;
      }

      const provider = providers.get(req.type);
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

        if (isActiveStatus(item.status)) {
          active[key] = item;
        } else {
          completed[key] = item;
        }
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

  // Step 2: Delta-check each registered provider
  const notifications: ReleaseNotificationEvent[] = [];

  for (const [mediaType, provider] of providers.entries()) {
    console.log(`[sync] Fetching 24h delta updates for provider "${mediaType}"...`);
    const remoteUpdates = await provider.fetchDeltaUpdates();

    const candidates: Array<{
      key: string;
      id: string;
      previous: CatalogItem;
      source: 'active' | 'completed';
    }> = [];

    for (const [remoteId, remoteUpdatedAt] of Object.entries(remoteUpdates)) {
      const key = makeItemKey(mediaType, remoteId);
      const existingActive = active[key];
      if (existingActive && remoteUpdatedAt > existingActive.updatedAt) {
        candidates.push({
          key,
          id: remoteId,
          previous: existingActive,
          source: 'active',
        });
        continue;
      }

      const existingCompleted = completed[key];
      if (existingCompleted && remoteUpdatedAt > existingCompleted.updatedAt) {
        candidates.push({
          key,
          id: remoteId,
          previous: existingCompleted,
          source: 'completed',
        });
      }
    }

    stats.deltaCandidates += candidates.length;
    console.log(
      `[sync] Found ${candidates.length} tracked "${mediaType}" item(s) with newer timestamps.`,
    );

    for (let i = 0; i < candidates.length; i++) {
      const { key, id, previous, source } = candidates[i]!;
      try {
        const updated = await provider.fetchById(id);
        if (!updated) {
          console.warn(`[sync] Tracked item ${key} returned 404 during delta sync — preserving local record.`);
          continue;
        }

        const notification = detectReleaseNotification(key, previous, updated, todayUtc);
        if (notification) {
          notifications.push(notification);
        }

        if (isActiveStatus(updated.status)) {
          active[key] = updated;
          if (source === 'completed') {
            delete completed[key];
            stats.movedToActive++;
          }
        } else {
          completed[key] = updated;
          if (source === 'active') {
            delete active[key];
            stats.movedToCompleted++;
          }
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
  }

  stats.notificationsQueued = notifications.length;

  // Step 3: Persist updated catalog JSON files
  const writeResult = await writeCatalogs(active, completed, { dryRun: args.dryRun });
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

  // Step 5: Broadcast FCM topic notifications for release date announcements/shifts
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
      `[sync] Completed in ${elapsedSec}s (changed=${writeResult.changed}, dryRun=${args.dryRun})`,
      `  Requests:      ingested=${stats.requestsIngested}, existing=${stats.requestsSkippedExisting}, invalid=${stats.requestsDeletedInvalid}, transientErrors=${stats.requestsFailedTransient}`,
      `  Delta sync:    candidates=${stats.deltaCandidates}, updated=${stats.deltaUpdated}, failed=${stats.deltaFailed}`,
      `  Transitions:   active->completed=${stats.movedToCompleted}, completed->active=${stats.movedToActive}`,
      `  Notifications: queued=${stats.notificationsQueued}, sent=${stats.notificationsSent}, failed=${stats.notificationsFailed}`,
      `  Catalog sizes: active=${writeResult.meta.counts.active} (${formatBytes(writeResult.sizesBytes.active)}), completed=${writeResult.meta.counts.completed} (${formatBytes(writeResult.sizesBytes.completed)})`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[sync] Fatal error:', err);
  process.exit(1);
});
