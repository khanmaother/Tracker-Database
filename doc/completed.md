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
- [x] Verified all three public Raw GitHub URLs return HTTP `200` with valid JSON:
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/meta.json` (281 bytes)
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/active.json` (21,846 items)
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/completed.json` (70,233 items)
