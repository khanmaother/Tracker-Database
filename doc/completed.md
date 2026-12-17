# Tracker-Database — Completed Tasks

Record of completed implementation and local verification work for `Tracker-Database`. For remaining launch and future tasks, see [steps.md](./steps.md).

## Phase 1: Repository & TypeScript Scaffolding
- [x] Initialized `Tracker-Database` repository (`git init`) with ESM `package.json` ([package.json](../package.json))
- [x] Installed minimal dependencies (`firebase-admin`, `typescript`, `tsx`, `@types/node`)
- [x] Configured strict TypeScript (`NodeNext`, `noEmit: true`, `noUncheckedIndexedAccess: true`) in [tsconfig.json](../tsconfig.json)
- [x] Added [.gitignore](../.gitignore) ignoring `node_modules/`, `.env`, service account keys, checkpoints, and logs
- [x] Added npm scripts (`seed`, `sync`, `sync:dry`, `validate`, `typecheck`)
- [x] Moved project to `C:\Users\asfan\projects\Tracker-Database`

## Phase 2: Shared Schema & Storage Layer
- [x] Defined unified, extensible item schema (`MediaType`, `ItemStatus`, `NextRelease`, `CatalogItem`, `CatalogMap`, `CatalogMeta`, `RequestedItem`, `ReleaseNotificationEvent`) in [src/types.ts](../src/types.ts)
- [x] Implemented deterministic sorted-key, compact one-entry-per-line JSON storage with atomic writes, SHA-256 `meta.json` change detection, and 45 MB / 95 MB file-size guardrails in [src/lib/storage.ts](../src/lib/storage.ts)

## Phase 3: TVmaze API Client & Extensible Provider
- [x] Defined `MediaProvider` interface in [src/providers/provider.ts](../src/providers/provider.ts) for future `book`, `anime`, and `manga` providers
- [x] Built rate-limited TVmaze HTTP client (550 ms pacing, `429 Retry-After` + `5xx` exponential backoff, clean `404` handling) in [src/lib/tvmaze.ts](../src/lib/tvmaze.ts)
- [x] Implemented TVmaze status/episode/show mapping and provider registry in [src/providers/tvmazeProvider.ts](../src/providers/tvmazeProvider.ts)

## Phase 4: Minimal Firebase Admin Integration
- [x] Implemented lazy `firebase-admin` bridge in [src/lib/firebase.ts](../src/lib/firebase.ts) reading `FIREBASE_SERVICE_ACCOUNT` (raw JSON or base64)
- [x] Implemented Firestore `requested_items` queue reader and chunked batch deletion (max 450 ops/batch)
- [x] Implemented FCM topic broadcast sender (`<type>_<id>`) with topic regex validation, announced/shifted copy formatting, and per-topic error isolation

## Phase 5: Pipeline & Validation Scripts
- [x] Implemented full-catalog seeder in [src/scripts/seed.ts](../src/scripts/seed.ts) using bulk `/schedule` + `/schedule/web` pre-fetch, `/shows?page={n}` pagination (zero follow-up requests for `Ended` shows), and targeted `_links.nextepisode` resolution
- [x] Implemented daily delta sync in [src/scripts/sync.ts](../src/scripts/sync.ts) handling `requested_items` ingestion, `/updates/shows?since=day` delta checks (including revival detection in `completed.json`), status bucket transitions, release-date change notifications, `--dry-run`, and `--no-firebase`
- [x] Implemented catalog validator in [src/scripts/validate.ts](../src/scripts/validate.ts) checking JSON syntax, item schema, key overlap, bucket-status integrity, `meta.json` counts/SHA-256 hashes, and GitHub file-size limits

## Phase 6: Automation & Documentation
- [x] Created daily GitHub Actions workflow (`0 6 * * *` cron, `workflow_dispatch` with `dry_run` & `skip_firebase` inputs, concurrency guard, conditional commit) in [.github/workflows/sync-daily.yml](../.github/workflows/sync-daily.yml)
- [x] Documented Raw GitHub URLs, local CLI commands, unified schema, Firebase touchpoints, and provider extension instructions in [README.md](../README.md)

## Phase 7: Local Verification & Full Initial Seed
- [x] `npm run typecheck` — passed with 0 errors
- [x] `npm run seed -- --max-pages=2 --schedule-days=1` — smoke test passed in 9.6s (485 shows)
- [x] Added `/schedule/full` single-request bulk pre-fetch to [src/lib/tvmaze.ts](../src/lib/tvmaze.ts) and [src/scripts/seed.ts](../src/scripts/seed.ts) (pre-populated 1,128 shows from 5,160 entries in 1 call)
- [x] Full initial seed (`npm run seed`) — completed in 225.6s across 387 pages (405 TVmaze requests, 0 failures):
  - `data/active.json`: 21,846 items (4.88 MB)
  - `data/completed.json`: 70,233 items (15.09 MB)
  - `data/meta.json`: 281 B
- [x] `npm run validate` — passed all schema, overlap, bucket-status, SHA-256 hash, and file-size checks on all 92,079 shows
- [x] `npm run sync:dry` — verified against live TVmaze `/updates/shows?since=day` (111 delta updates processed, 5 `active → completed` transitions, 8 notifications queued, 0 errors); refined notification logic so advancing to a new episode after an old episode airs triggers `announced` rather than `shifted`

## Phase 8: GitHub Publication & Raw URL Verification
- [x] Created public GitHub repository `khanmaother/Tracker-Database` (https://github.com/khanmaother/Tracker-Database) and pushed `main`
- [x] Added [.gitattributes](../.gitattributes) enforcing LF line endings so `meta.json` SHA-256 hashes stay consistent across Windows and Linux
- [x] Verified initial Raw GitHub URLs returned HTTP `200` with valid JSON

## Phase 9: 5-Bucket `data/shows/` Layout & Sharded Episode Storage
- [x] Refactored [src/types.ts](../src/types.ts) and [src/lib/storage.ts](../src/lib/storage.ts) to 5 buckets under `data/shows/` (`releasing`, `active`, `tbd`, `in-development`, `completed`) plus 200 deterministic episode shards (`data/shows/episodes/000.json`–`199.json`) referenced by `fileId`
- [x] Added `getShowEpisodes()` and `fetchEpisodesById()` to [src/lib/tvmaze.ts](../src/lib/tvmaze.ts) and [src/providers/tvmazeProvider.ts](../src/providers/tvmazeProvider.ts)
- [x] Created resumable [src/scripts/seed-episodes.ts](../src/scripts/seed-episodes.ts) (`npm run seed:episodes`) with checkpoint flushing and automatic skip of already-cached shows
- [x] Updated [src/scripts/seed.ts](../src/scripts/seed.ts), [src/scripts/sync.ts](../src/scripts/sync.ts) (including stale `releasing.json` airdate rollover & on-demand episode caching for `completed` shows via `requested_items`), and [src/scripts/validate.ts](../src/scripts/validate.ts)
- [x] Migrated all 92,079 shows into `data/shows/`:
  - `releasing.json`: 1,009 items (350.0 KB)
  - `active.json`: 13,451 items (3.10 MB)
  - `tbd.json`: 5,514 items (1.34 MB)
  - `in-development.json`: 1,872 items (406.6 KB)
  - `completed.json`: 70,233 items (16.03 MB)
- [x] Verified `npm run typecheck`, `npm run seed:episodes -- --buckets=releasing --limit=20 --save-every=10` (20 shows / 5,382 episodes / 292.0 KB), and `npm run validate` (PASSED)

## Phase 10: Platform/Language Filter Config & Frontend Integration Doc
- [x] Created [config/tv-filter.json](../config/tv-filter.json) (`languages: []` unrestricted, `countries: []` unrestricted, 86 US-popular TVmaze platform names verified against exact TVmaze spellings) and [src/lib/filter.ts](../src/lib/filter.ts)
- [x] Added `language`, `country`, and `meta.platforms` summary counts to [src/types.ts](../src/types.ts), [src/lib/tvmaze.ts](../src/lib/tvmaze.ts), [src/providers/tvmazeProvider.ts](../src/providers/tvmazeProvider.ts), [src/lib/storage.ts](../src/lib/storage.ts), and [src/scripts/validate.ts](../src/scripts/validate.ts)
- [x] Wired `config/tv-filter.json` into [src/scripts/seed.ts](../src/scripts/seed.ts) (with `--no-filter` override; Firestore `requested_items` in `sync.ts` always bypasses this filter)
- [x] Wrote [doc/frontend-integration.md](./frontend-integration.md) documenting raw URLs, IndexedDB/AsyncStorage caching, platform/language/country filtering, episode shard lookups + live TVmaze fallback, on-demand `requested_items` contract, Firestore security rule requirements, and FCM topic payloads
- [x] Added `showType`, `genres`, `showTypes: []` config filter, and `meta.showTypes` / `meta.genres` summaries
- [x] Re-seeded curated catalog (`npm run seed` in 223.1s, 399 requests, 0 errors; 23,548 kept / 68,542 filtered out):
  - `shows/releasing.json`: 403 items (171.5 KB)
  - `shows/active.json`: 2,885 items (920.7 KB)
  - `shows/tbd.json`: 2,178 items (717.4 KB)
  - `shows/in-development.json`: 822 items (227.1 KB)
  - `shows/completed.json`: 17,260 items (5.31 MB)
  - `shows/meta.json`: 3.2 KB (includes `platforms`, `showTypes`, and `genres` summary maps)
- [x] Seeded all `releasing` bucket episode histories (`npm run seed:episodes -- --buckets=releasing` in 224.1s, 403 requests, 0 failures): 169 shards, 403 shows, 139,108 episodes (8.13 MB)
- [x] Verified `npm run typecheck` and `npm run validate` (PASSED) and pushed to `khanmaother/Tracker-Database` (`main`)

## Phase 11: Auto-Discovery of Brand-New Shows & Empty-Episode Guards
- [x] Added `maxSeenIds` tracking to [src/types.ts](../src/types.ts), [src/lib/storage.ts](../src/lib/storage.ts), [src/scripts/seed.ts](../src/scripts/seed.ts), and [src/scripts/sync.ts](../src/scripts/sync.ts) so daily sync auto-discovers brand-new TVmaze shows (`id > maxSeenIds.tv`) matching `config/tv-filter.json`
- [x] Updated [src/scripts/seed-episodes.ts](../src/scripts/seed-episodes.ts) to default to `releasing,active,tbd` (skipping `in-development`) and skip caching shows with `0` episodes
- [x] Updated [src/scripts/sync.ts](../src/scripts/sync.ts) to avoid empty `episodes: []` writes and skip `/episodes` calls for `in-development` shows without a `nextRelease`, and added empty-shard + `maxSeenIds` validation in [src/scripts/validate.ts](../src/scripts/validate.ts)
- [x] Initialized `meta.maxSeenIds.tv = 96607` and verified `npm run typecheck`, `npm run validate`, and `npm run sync:dry` (55 delta updates, 45 episodes refreshed, 8 bucket transitions, 0 failures)
