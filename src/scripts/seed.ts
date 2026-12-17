import { loadTvFilterConfig, matchesTvFilter } from '../lib/filter.js';
import {
  createEmptyBuckets,
  formatBytes,
  loadShowBuckets,
  upsertShowInBuckets,
  writeShowBuckets,
} from '../lib/storage.js';
import { TvMazeClient, type TvMazeEpisode } from '../lib/tvmaze.js';
import {
  mapTvMazeEpisodeToNextRelease,
  mapTvMazeShowToCatalogItem,
} from '../providers/tvmazeProvider.js';
import {
  getShowBucket,
  isActiveStatus,
  makeItemKey,
  SHOW_BUCKETS,
  type NextRelease,
} from '../types.js';

interface SeedArgs {
  maxPages: number | null;
  scheduleDays: number;
  skipEpisodes: boolean;
  noFilter: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): SeedArgs {
  let maxPages: number | null = null;
  let scheduleDays = 7;
  let skipEpisodes = false;
  let noFilter = false;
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
    } else if (arg === '--no-filter') {
      noFilter = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npm run seed -- [options]',
          '',
          'Options:',
          '  --max-pages=<n>      Limit /shows?page= scan to first n pages (for testing)',
          '  --schedule-days=<n>  Fallback days of /schedule & /schedule/web (default: 7)',
          '  --skip-episodes      Skip individual _links.nextepisode lookups',
          '  --no-filter          Ignore config/tv-filter.json and include all TVmaze shows',
          '  --dry-run            Run without writing data/shows/*.json files',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return { maxPages, scheduleDays, skipEpisodes, noFilter, dryRun };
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

  const filter = args.noFilter ? null : await loadTvFilterConfig();
  if (filter && filter.isActive) {
    console.log(
      `[seed] Loaded config/tv-filter.json (languages=${filter.languages.size || 'ALL'}, countries=${filter.countries.size || 'ALL'}, showTypes=${filter.showTypes.size || 'ALL'}, platforms=${filter.platforms.size || 'ALL'})`,
    );
  } else {
    console.log('[seed] Filter disabled — ingesting all TVmaze shows.');
  }

  console.log(
    `[seed] Starting TVmaze 5-bucket catalog seed (maxPages=${args.maxPages ?? 'ALL'}, skipEpisodes=${args.skipEpisodes}, dryRun=${args.dryRun})`,
  );

  // Preserve any previously cached episode fileId pointers if re-seeding
  const existingFileIds = new Map<string, string>();
  const existing = await loadShowBuckets();
  for (const bucket of SHOW_BUCKETS) {
    for (const [key, item] of Object.entries(existing.buckets[bucket])) {
      if (item.fileId) {
        existingFileIds.set(key, item.fileId);
      }
    }
  }
  if (existingFileIds.size > 0) {
    console.log(`[seed] Preserving ${existingFileIds.size} existing episode fileId reference(s).`);
  }

  const scheduleNextByShowId = await prefetchUpcomingSchedule(client, args.scheduleDays);
  const buckets = createEmptyBuckets();
  const missingEpisodeLookups: Array<{ key: string; href: string }> = [];

  let page = 0;
  let totalShows = 0;
  let keptShows = 0;
  let filteredOutShows = 0;
  let maxSeenTvId = 0;

  while (args.maxPages === null || page < args.maxPages) {
    const shows = await client.getShowsPage(page);
    if (!shows || shows.length === 0) {
      console.log(`[seed] Reached end of TVmaze catalog at page ${page}.`);
      break;
    }

    for (const show of shows) {
      totalShows++;
      if (show.id > maxSeenTvId) {
        maxSeenTvId = show.id;
      }
      const id = String(show.id);
      const key = makeItemKey('tv', id);
      const preloadedNext = scheduleNextByShowId.get(id) ?? null;
      const item = mapTvMazeShowToCatalogItem(show, {
        overrideNextRelease: preloadedNext,
        fileId: existingFileIds.get(key) ?? null,
      });

      if (filter && filter.isActive && !matchesTvFilter(item, filter)) {
        filteredOutShows++;
        continue;
      }

      keptShows++;
      const targetBucket = getShowBucket(item);
      buckets[targetBucket][key] = item;

      if (isActiveStatus(item.status) && !item.nextRelease && show._links?.nextepisode?.href) {
        missingEpisodeLookups.push({ key, href: show._links.nextepisode.href });
      }
    }

    page++;
    if (page % 25 === 0) {
      console.log(
        `[seed] Scanned ${page} pages (seen=${totalShows}, kept=${keptShows}, filteredOut=${filteredOutShows}: releasing=${Object.keys(buckets.releasing).length}, active=${Object.keys(buckets.active).length}, tbd=${Object.keys(buckets.tbd).length}, in-dev=${Object.keys(buckets['in-development']).length}, completed=${Object.keys(buckets.completed).length})...`,
      );
    }
  }

  console.log(
    `[seed] Finished page scan: ${page} pages, seen=${totalShows}, kept=${keptShows}, filteredOut=${filteredOutShows}.`,
  );

  if (!args.skipEpisodes && missingEpisodeLookups.length > 0) {
    console.log(
      `[seed] Resolving nextepisode details for ${missingEpisodeLookups.length} non-ended shows...`,
    );

    let resolved = 0;
    let failed = 0;

    for (let i = 0; i < missingEpisodeLookups.length; i++) {
      const { key, href } = missingEpisodeLookups[i]!;
      try {
        const episode = await client.getEpisodeByHref(href);
        const nextRelease = mapTvMazeEpisodeToNextRelease(episode);
        if (nextRelease) {
          // Locate current item and move bucket if needed (e.g. active -> releasing)
          for (const bucket of SHOW_BUCKETS) {
            const current = buckets[bucket][key];
            if (current) {
              current.nextRelease = nextRelease;
              const newBucket = getShowBucket(current);
              if (newBucket !== bucket) {
                upsertShowInBuckets(buckets, key, current, newBucket);
              }
              resolved++;
              break;
            }
          }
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

  const writeResult = await writeShowBuckets(buckets, {
    dryRun: args.dryRun,
    maxSeenIds: maxSeenTvId > 0 ? { tv: maxSeenTvId } : undefined,
  });
  for (const warning of writeResult.warnings) {
    console.warn(`[seed] ${warning}`);
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    [
      `[seed] Done in ${elapsedSec}s (${client.totalRequests} TVmaze requests, changed=${writeResult.changed}, dryRun=${args.dryRun})`,
      ...SHOW_BUCKETS.map(
        (b) =>
          `  shows/${b}.json:${' '.repeat(Math.max(1, 16 - b.length))}${writeResult.meta.counts[b]} items (${formatBytes(writeResult.sizesBytes[b])})`,
      ),
      `  shows/meta.json:      ${formatBytes(writeResult.sizesBytes.meta)} (episodesCached=${writeResult.meta.episodesCachedCount})`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error('[seed] Fatal error:', err);
  process.exit(1);
});
