# Tracker-Database — Next Steps & Launch Checklist

Core scaffolding, 5-bucket `data/shows/` pipeline, sharded episode storage, validation, and GitHub Actions workflow are implemented (see [completed.md](./completed.md)).

## Launch Steps

- [x] **Run curated initial catalog seed** (23,548 US-platform shows with `showType`, `genres`, `language`, `country` across 5 `data/shows/` buckets; `npm run validate` passed)
- [x] **Seed `releasing` bucket episode histories** (All 403 releasing shows / 139,108 episodes across 169 shards, 8.13 MB total)
- [x] **Push 5-bucket layout, `config/tv-filter.json`, episode shards, and `doc/frontend-integration.md` to GitHub** (https://github.com/khanmaother/Tracker-Database)
- [ ] **Optional: Backfill remaining episode histories (`npm run seed:episodes`)**
  - Remaining `active` + `tbd` shows: 5,063 shows (~45 min total; resumable with checkpoints every 100 shows; skips `in-development` and 0-episode shows by default).
  - Run `npm run validate` and push `data/shows/`.
- [ ] **Configure Firebase backend touchpoints (Spark free plan)**
  - Enable **Cloud Firestore** and **Cloud Messaging (FCM)** in the Firebase Console.
  - Generate a Firebase Admin Service Account private key JSON (**Project Settings → Service accounts → Generate new private key**).
  - Store the JSON (minified single-line or base64-encoded) as a GitHub Repository Secret named `FIREBASE_SERVICE_ACCOUNT` (**Settings → Secrets and variables → Actions**).
  - In your Firebase project's Firestore Security Rules, allow authenticated clients to `create` valid docs in `requested_items` (`docId: <type>_<id>`, fields: `id`, `type`, `requestedAt`) and deny client `read`/`update`/`delete`.
- [ ] **Verify GitHub Actions workflow**
  - Open **Actions → Daily Catalog Sync → Run workflow**.
  - Run once with `dry_run: true` and verify logs are clean.
  - Run once with `dry_run: false` and confirm conditional commit behavior works cleanly.

## Future Expansion Steps (Post-v1)

- [ ] **Add Movies provider (`type: "movie"`)** — Integrate TMDB (theatrical & digital release dates) under `data/movies/` (`upcoming.json`, `released.json`, `meta.json`) using `movie_<id>` keys (no episode shards needed).
- [ ] **Add Books provider (`type: "book"`)** — Implement `MediaProvider` in `src/providers/` and store under `data/books/`.
- [ ] **Add Anime / Manga providers (`type: "anime" | "manga"`)** — Implement `MediaProvider` and register in `createProviders()`.
- [ ] **Share schema types with frontend** — Import or copy `src/types.ts` into the React / React Native app.
