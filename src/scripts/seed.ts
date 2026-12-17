import { formatBytes, writeCatalogs } from '../lib/storage.js';
import { TvMazeClient, type TvMazeEpisode } from '../lib/tvmaze.js';
import {
  mapTvMazeEpisodeToNextRelease,
  mapTvMazeShowToCatalogItem,
} from '../providers/tvmazeProvider.js';
import {
  isActiveStatus,
  makeItemKey,
  type CatalogMap,
  type NextRelease,
} from '../types.js';

interface SeedArgs {
  maxPages: number | null;
  scheduleDays: number;
  skipEpisodes: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): SeedArgs {
  let maxPages: number | null = null;
  let scheduleDays = 7;
  let skipEpisodes = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg.startsWith('--max-pages=')) {
      const val = Number(arg.slice('--max-pages='.length));
      if (!Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid --max-pages value: ${arg}`);
      }
      maxPages = val;
    } else if (arg.startsWith('--schedule-days=')) {
      const val = Number(arg.slice('--schedule-days='.length));
      if (!Number.isInteger(val) || val < 0) {
        throw new Error(`Invalid --schedule-days value: ${arg}`);
      }
      scheduleDays = val;
    } else if (arg === '--skip-episodes') {
      skipEpisodes = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npm run seed -- [options]',
          '',
          'Options:',
          '  --max-pages=<n>      Limit /shows?page= scan to first n pages (for testing)',
          '  --schedule-days=<n>  Days of /schedule & /schedule/web to pre-fetch (default: 7)',
          '  --skip-episodes      Skip individual _links.nextepisode lookups',
          '  --dry-run            Run without writing data/*.json files',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return { maxPages, scheduleDays, skipEpisodes, dryRun };
}

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function extractShowIdFromEpisode(episode: TvMazeEpisode): string | null {
  const id = episode.show?.id ?? episode._embedded?.show?.id;
  return typeof id === 'number' ? String(id) : null;
}

function recordEarlierNextRelease(
  map: Map<string, NextRelease>,
  showId: string,
  candidate: NextRelease | null,
): void {
  if (!candidate) return;
  const existing = map.get(showId);
  if (!existing || candidate.date < existing.date) {
    map.set(showId, candidate);
  }
}

async function prefetchUpcomingSchedule(
  client: TvMazeClient,
  days: number,
): Promise<Map<string, NextRelease>> {
  const nextByShowId = new Map<string, NextRelease>();
  if (days <= 0) return nextByShowId;

  const todayUtc = formatUtcDate(new Date());

  try {
    console.log('[seed] Pre-fetching upcoming episodes from TVmaze /schedule/full...');
    const fullSchedule = await client.getFullSchedule();
    for (const ep of fullSchedule) {
      if (!ep.airdate || ep.airdate < todayUtc) continue;
      const showId = extractShowIdFromEpisode(ep);
      if (!showId) continue;
      recordEarlierNextRelease(nextByShowId, showId, mapTvMazeEpisodeToNextRelease(ep));
    }
    console.log(
      `[seed] Pre-populated next episodes for ${nextByShowId.size} shows from /schedule/full (${fullSchedule.length} total entries).`,
    );
    return nextByShowId;
  } catch (err) {
    console.warn(
      `[seed] /schedule/full failed (${(err as Error).message}); falling back to ${days}-day /schedule + /schedule/web...`,
    );
  }

  const base = new Date();
  console.log(`[seed] Pre-fetching ${days} day(s) of TVmaze broadcast & web schedules...`);

  for (let offset = 0; offset < days; offset++) {
    const target = new Date(base.getTime() + offset * 86_400_000);
    const dateStr = formatUtcDate(target);

    const [broadcast, web] = [
      await client.getSchedule(dateStr),
      await client.getWebSchedule(dateStr),
    ];

    for (const ep of [...broadcast, ...web]) {
      const showId = extractShowIdFromEpisode(ep);
      if (!showId) continue;
      recordEarlierNextRelease(nextByShowId, showId, mapTvMazeEpisodeToNextRelease(ep));
    }
  }

  console.log(`[seed] Pre-populated next episodes for ${nextByShowId.size} shows from schedules.`);
  return nextByShowId;
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const client = new TvMazeClient();

  console.log(
    `[seed] Starting TVmaze catalog seed (maxPages=${args.maxPages ?? 'ALL'}, scheduleDays=${args.scheduleDays}, skipEpisodes=${args.skipEpisodes}, dryRun=${args.dryRun})`,
  );

  const scheduleNextByShowId = await prefetchUpcomingSchedule(client, args.scheduleDays);

  const active: CatalogMap = {};
  const completed: CatalogMap = {};
  const missingEpisodeLookups: Array<{ key: string; href: string }> = [];

  let page = 0;
  let totalShows = 0;

  while (args.maxPages === null || page < args.maxPages) {
    const shows = await client.getShowsPage(page);
    if (!shows || shows.length === 0) {
      console.log(`[seed] Reached end of TVmaze catalog at page ${page}.`);
      break;
    }

    for (const show of shows) {
      totalShows++;
      const id = String(show.id);
      const key = makeItemKey('tv', id);
      const preloadedNext = scheduleNextByShowId.get(id) ?? null;
      const item = mapTvMazeShowToCatalogItem(show, preloadedNext);

      if (isActiveStatus(item.status)) {
        active[key] = item;
        const nextHref = show._links?.nextepisode?.href;
        if (!item.nextRelease && nextHref) {
          missingEpisodeLookups.push({ key, href: nextHref });
        }
      } else {
        completed[key] = item;
      }
    }

    page++;
    if (page % 25 === 0) {
      console.log(
        `[seed] Scanned ${page} pages (${totalShows} shows: ${Object.keys(active).length} active, ${Object.keys(completed).length} completed)...`,
      );
    }
  }

  console.log(
    `[seed] Finished page scan: ${page} pages, ${totalShows} shows (${Object.keys(active).length} active, ${Object.keys(completed).length} completed).`,
  );

  if (!args.skipEpisodes && missingEpisodeLookups.length > 0) {
    console.log(
      `[seed] Resolving nextepisode details for ${missingEpisodeLookups.length} active shows...`,
    );

    let resolved = 0;
    let failed = 0;

    for (let i = 0; i < missingEpisodeLookups.length; i++) {
      const { key, href } = missingEpisodeLookups[i]!;
      try {
        const episode = await client.getEpisodeByHref(href);
        const nextRelease = mapTvMazeEpisodeToNextRelease(episode);
        if (nextRelease && active[key]) {
          active[key]!.nextRelease = nextRelease;
          resolved++;
        }
      } catch (err) {
        failed++;
        console.warn(`[seed] Failed to fetch nextepisode for ${key}: ${(err as Error).message}`);
      }

      if ((i + 1) % 100 === 0 || i + 1 === missingEpisodeLookups.length) {
        console.log(
          `[seed] Episode lookups: ${i + 1}/${missingEpisodeLookups.length} (resolved=${resolved}, failed=${failed})`,
        );
      }
    }
  } else if (args.skipEpisodes && missingEpisodeLookups.length > 0) {
    console.log(
      `[seed] Skipping ${missingEpisodeLookups.length} individual nextepisode lookups (--skip-episodes).`,
    );
  }

  const writeResult = await writeCatalogs(active, completed, { dryRun: args.dryRun });
  for (const warning of writeResult.warnings) {
    console.warn(`[seed] ${warning}`);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    [
      `[seed] Done in ${elapsedSec}s (${client.totalRequests} TVmaze requests)`,
      `  active.json:    ${writeResult.meta.counts.active} items (${formatBytes(writeResult.sizesBytes.active)})`,
      `  completed.json: ${writeResult.meta.counts.completed} items (${formatBytes(writeResult.sizesBytes.completed)})`,
      `  meta.json:      ${formatBytes(writeResult.sizesBytes.meta)} (changed=${writeResult.changed}, dryRun=${args.dryRun})`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[seed] Fatal error:', err);
  process.exit(1);
});
