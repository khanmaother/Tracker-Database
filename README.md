# Tracker-Database

Zero-cost public catalog database and automated daily delta-sync pipeline for the media tracker mobile & web app.

- **v1 Scope:** TV shows via the [TVmaze API](https://www.tvmaze.com/api) under `data/shows/`, filtered by [config/tv-filter.json](./config/tv-filter.json) (platforms popular in America; all languages allowed by default; on-demand Firestore `requested_items` always bypass this filter).
- **Frontend Contract:** See [doc/frontend-integration.md](./doc/frontend-integration.md) for caching, platform/language/country filtering, episode shard loading, on-demand `requested_items`, and FCM topic payloads.
- **Runtime:** Node.js 22 LTS + TypeScript (`tsx`).
- **Delivery:** Public Raw GitHub URLs split into 5 lightweight status buckets + 200 deterministic episode shards (`data/shows/episodes/000.json`–`199.json`).
- **Automation:** GitHub Actions cron job (daily at 06:00 UTC) with conditional commits.
- **Firebase Touchpoints (Minimal):** The frontend owns Auth, user profiles, personal tracking lists, and FCM topic subscriptions. This repo only uses `firebase-admin` to drain the Firestore `requested_items` queue and publish FCM topic broadcasts when a release date appears or shifts.

---

## Raw GitHub Data URLs (`data/shows/`)

Once pushed to GitHub (`main` branch), the React / React Native client reads:

- **Manifest (check first, ~450 bytes):**
  `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/meta.json`
- **5 Status Buckets:**
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/releasing.json` — `Running` shows with a scheduled upcoming `nextRelease`
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/active.json` — `Running` shows between seasons (no upcoming `nextRelease` yet)
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/tbd.json` — `To Be Determined`
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/in-development.json` — `In Development`
  - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/completed.json` — `Ended`
- **Episode Release History Shards (loaded on demand using `item.fileId`):**
  `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows/episodes/<fileId>.json` (e.g. `042.json`)

If `item.fileId` is non-null, fetch `episodes/<fileId>.json` and read `shard["tv_<id>"].episodes`. If `item.fileId` is `null` (e.g., an uncached `completed` show), fall back to `GET https://api.tvmaze.com/shows/<id>/episodes` and optionally write the show ID to Firestore `requested_items` so the next daily sync caches it into GitHub.

---

## Local Commands

```bash
npm install

# Type-check TypeScript
npm run typecheck

# Full TVmaze 5-bucket catalog seed (uses config/tv-filter.json; pass --no-filter for all shows)
npm run seed

# Resumably seed full episode release lists into data/shows/episodes/000..199.json
# Defaults to releasing, active, and tbd (skips in-development & 0-episode shows)
npm run seed:episodes

# Seed only releasing shows first (~10 min) or test with a limit:
npm run seed:episodes -- --buckets=releasing
npm run seed:episodes -- --buckets=releasing --limit=25

# Validate all 5 bucket files, meta.json hashes, and all episode shards
npm run validate

# Dry-run daily sync locally (no file writes, no Firebase required)
npm run sync:dry

# Live sync without Firebase
npm run sync -- --no-firebase
```

---

## Unified Item Schema (`src/types.ts`)

Every index item key uses `<type>_<id>` (for example, `tv_44933`):

```json
{
  "tv_44933": {
    "id": "44933",
    "type": "tv",
    "title": "Severance",
    "status": "Running",
    "platform": "Apple TV+",
    "image": "https://static.tvmaze.com/uploads/images/medium_portrait/...",
    "nextRelease": {
      "season": 3,
      "number": 1,
      "title": "TBA",
      "date": "2026-12-20",
      "timestamp": "2026-12-20T05:00:00+00:00"
    },
    "fileId": "133",
    "updatedAt": 1765915200
  }
}
```

Each episode shard (`data/shows/episodes/133.json`) stores compact per-episode release history:

```json
{
  "tv_44933": {
    "id": "44933",
    "title": "Severance",
    "updatedAt": 1765915200,
    "episodes": [
      { "s": 1, "n": 1, "t": "Good News About Hell", "d": "2022-02-18" }
    ]
  }
}
```

Share `src/types.ts` directly with your React / React Native frontend so both projects stay strictly typed to the same contract.

---

## Firebase Setup (Minimal Backend Touchpoints)

1. In the Firebase Console (free **Spark** plan), enable **Cloud Firestore** and **Cloud Messaging (FCM)**.
2. Go to **Project Settings → Service accounts → Generate new private key** to download a service account JSON file.
3. Add that JSON (raw single-line or base64-encoded) as a GitHub Repository Secret named `FIREBASE_SERVICE_ACCOUNT` under **Settings → Secrets and variables → Actions**.
4. **Firestore `requested_items` contract:**
   - Collection: `requested_items`
   - Document ID: `<type>_<id>` (e.g., `tv_44933`) so concurrent user requests deduplicate automatically
   - Fields: `id` (`string`), `type` (`"tv" | "book" | "anime" | "manga"`), `requestedAt` (`Timestamp`)
   - Works both for adding brand-new items and for on-demand episode caching of `completed` shows where `fileId === null`.
5. **FCM Topics contract:**
   - Clients subscribe to `<type>_<id>` (e.g., `tv_44933`).
   - `sync.ts` broadcasts to that topic whenever an active item's upcoming `nextRelease.date` newly appears (`eventType: "announced"`) or the same upcoming episode is rescheduled (`eventType: "shifted"`).
