import {
  formatBytes,
  loadShowBuckets,
  readEpisodeShard,
  writeEpisodeShard,
  writeShowBuckets,
} from '../lib/storage.js';
import { TvMazeProvider } from '../providers/tvmazeProvider.js';
import {
  computeEpisodeFileId,
  EPISODE_SEED_DEFAULT_BUCKETS,
  isShowBucket,
  SHOW_BUCKETS,
  type EpisodeShardMap,
  type ShowBucket,
} from '../types.js';

interface SeedEpisodesArgs {
  buckets: ShowBucket[];
  limit: number | null;
  saveEvery: number;
  force: boolean;
  dryRun: boolean;
}

function parseArgs(argv: string[]): SeedEpisodesArgs {
  let buckets: ShowBucket[] = [...EPISODE_SEED_DEFAULT_BUCKETS];
  let limit: number | null = null;
  let saveEvery = 100;
  let force = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg.startsWith('--buckets=')) {
      const raw = arg.slice('--buckets='.length).trim();
      if (raw === 'all') {
        buckets = [...SHOW_BUCKETS];
      } else {
        const parsed = raw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const b of parsed) {
          if (!isShowBucket(b)) {
            throw new Error(`Unknown bucket "${b}". Valid buckets: ${SHOW_BUCKETS.join(', ')}, all`);
          }
        }
        buckets = parsed as ShowBucket[];
      }
    } else if (arg.startsWith('--limit=')) {
      const val = Number(arg.slice('--limit='.length));
      if (!Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid --limit value: ${arg}`);
      }
      limit = val;
    } else if (arg.startsWith('--save-every=')) {
      const val = Number(arg.slice('--save-every='.length));
      if (!Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid --save-every value: ${arg}`);
      }
      saveEvery = val;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Usage: npm run seed:episodes -- [options]',
          '',
          'Resumably fetches full episode release lists into sharded data/shows/episodes/<fileId>.json files.',
          'Automatically skips shows that already have a cached fileId (unless --force is passed).',
          '',
          'Options:',
          '  --buckets=<list|all>  Comma-separated buckets (default: releasing,active,tbd)',
          '  --limit=<n>           Fetch at most n shows in this run',
          '  --save-every=<n>      Flush modified shards & index files every n shows (default: 100)',
          '  --force               Re-fetch episodes even if fileId is already set',
          '  --dry-run             Fetch without writing files',
        ].join('\n'),
      );
      process.exit(0);
    }
  }

  return { buckets, limit, saveEvery, force, dryRun };
}

async function flushDirty(
  dirtyShards: Set<string>,
  shardCache: Map<string, EpisodeShardMap>,
  buckets: Awaited<ReturnType<typeof loadShowBuckets>>['buckets'],
  dryRun: boolean,
): Promise<{ shardsWritten: number; totalShardBytes: number }> {
  let shardsWritten = 0;
  let totalShardBytes = 0;

  for (const fileId of dirtyShards) {
    const shard = shardCache.get(fileId);
    if (!shard) continue;
    const res = await writeEpisodeShard(fileId, shard, { dryRun });
    if (res.changed) shardsWritten++;
    totalShardBytes += res.sizeBytes;
  }
  dirtyShards.clear();

  await writeShowBuckets(buckets, { dryRun, forceMetaTouch: shardsWritten > 0 });
  return { shardsWritten, totalShardBytes };
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const provider = new TvMazeProvider();

  const { buckets } = await loadShowBuckets();

  const queue: Array<{ bucket: ShowBucket; key: string }> = [];
  for (const bucket of args.buckets) {
    const keys = Object.keys(buckets[bucket]).sort();
    for (const key of keys) {
      const item = buckets[bucket][key]!;
      if (item.type !== 'tv') continue;
      if (!args.force && item.fileId !== null) continue;
      queue.push({ bucket, key });
    }
  }

  const targetCount = args.limit !== null ? Math.min(args.limit, queue.length) : queue.length;
  console.log(
    `[seed:episodes] Buckets=[${args.buckets.join(',')}] pending=${queue.length} target=${targetCount} saveEvery=${args.saveEvery} dryRun=${args.dryRun}`,
  );

  if (targetCount === 0) {
    console.log('[seed:episodes] Nothing to fetch — all targeted shows already have cached episodes.');
    return;
  }

  const shardCache = new Map<string, EpisodeShardMap>();
  const dirtyShards = new Set<string>();

  let processed = 0;
  let cached = 0;
  let skippedEmpty = 0;
  let totalEpisodes = 0;
  let failed = 0;

  for (let i = 0; i < targetCount; i++) {
    const { bucket, key } = queue[i]!;
    const item = buckets[bucket][key]!;
    const fileId = computeEpisodeFileId(item.id);

    try {
      const episodes = await provider.fetchEpisodesById(item.id);
      if (episodes !== null && episodes.length > 0) {
        let shard = shardCache.get(fileId);
        if (!shard) {
          shard = await readEpisodeShard(fileId);
          shardCache.set(fileId, shard);
        }

        shard[key] = {
          id: item.id,
          title: item.title,
          updatedAt: item.updatedAt,
          episodes,
        };
        dirtyShards.add(fileId);

        item.fileId = fileId;
        cached++;
        totalEpisodes += episodes.length;
      } else if (episodes !== null) {
        skippedEmpty++;
      } else {
        console.warn(`[seed:episodes] 404 episodes for ${key} (${item.title}) — skipping.`);
      }
    } catch (err) {
      failed++;
      console.error(`[seed:episodes] Error fetching episodes for ${key}: ${(err as Error).message}`);
    }

    processed++;

    if (processed % args.saveEvery === 0 || processed === targetCount) {
      const flushed = await flushDirty(dirtyShards, shardCache, buckets, args.dryRun);
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      const remaining = targetCount - processed;
      const rate = processed / Math.max(0.1, (Date.now() - startedAt) / 1000);
      const etaMin = (remaining / Math.max(0.01, rate) / 60).toFixed(1);
      console.log(
        `[seed:episodes] Checkpoint ${processed}/${targetCount} (cached=${cached}, skippedEmpty=${skippedEmpty}, episodes=${totalEpisodes}, failed=${failed}, shardsWritten=${flushed.shardsWritten}, batchSize=${formatBytes(flushed.totalShardBytes)}, elapsed=${elapsedSec}s, ETA=${etaMin}m)`,
      );
    }
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `[seed:episodes] Done in ${elapsedSec}s (${provider.client.totalRequests} requests): cached=${cached}, skippedEmpty=${skippedEmpty}, episodes=${totalEpisodes}, failed=${failed}, remainingInBuckets=${queue.length - processed}`,
  );
}

main().catch((err) => {
  console.error('[seed:episodes] Fatal error:', err);
  process.exit(1);
});
