# Tracker-Database

Zero-cost public catalog database and automated daily delta-sync pipeline for the media tracker mobile & web app.

- **v1 Scope:** TV shows via the [TVmaze API](https://www.tvmaze.com/api) (with an extensible `type` schema & provider interface ready for future `book`, `anime`, and `manga` support).
- **Runtime:** Node.js 22 LTS + TypeScript (`tsx`).
- **Delivery:** Public Raw GitHub URLs (`data/meta.json`, `data/active.json`, `data/completed.json`).
- **Automation:** GitHub Actions cron job (daily at 06:00 UTC) with conditional commits.
- **Firebase Touchpoints (Minimal):** The frontend owns Auth, user profiles, personal tracking lists, and FCM topic subscriptions. This repo only uses `firebase-admin` to drain the Firestore `requested_items` queue and publish FCM topic broadcasts when a release date appears or shifts.

---

## Raw GitHub Data URLs

Once pushed to GitHub (`main` branch), the React Native / web client reads:

- **Manifest (check first, ~280 bytes):**
  `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/meta.json`
- **Active catalog (`Running`, `In Development`, `To Be Determined`):**
  `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/active.json`
- **Completed catalog (`Ended`):**
  `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/completed.json`

Compare `meta.json`'s `hashes.active` and `hashes.completed` against cached hashes on the client so you only re-download full JSON files when data actually changes.

---

## Local Commands

```bash
npm install

# Type-check TypeScript
npm run typecheck

# Quick smoke-test seed (first 2 TVmaze pages)
npm run seed -- --max-pages=2

# Full TVmaze catalog seed (one-time)
npm run seed

# Validate data/*.json schema, hashes, and GitHub file-size limits
npm run validate

# Dry-run daily sync locally (no file writes, no Firebase required)
npm run sync:dry

# Live sync without Firebase
npm run sync -- --no-firebase
```

### Seed Options

- `--max-pages=<n>`: Limit `/shows?page=` pagination to `n` pages (great for testing).
- `--schedule-days=<n>`: Days of `/schedule` & `/schedule/web` to pre-fetch in bulk (default: `7`).
- `--skip-episodes`: Skip individual `_links.nextepisode` lookups.
- `--dry-run`: Run without writing `data/*.json`.

---

## Unified Item Schema (`src/types.ts`)

Every item key uses `<type>_<id>` (for example, `tv_44933`):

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
    "updatedAt": 1765915200
  }
}
```

Share `src/types.ts` directly with your React Native / web frontend so both projects stay strictly typed to the same contract.

---

## Firebase Setup (Minimal Backend Touchpoints)

1. In the Firebase Console (free **Spark** plan), enable **Cloud Firestore** and **Cloud Messaging (FCM)**.
2. Go to **Project Settings → Service accounts → Generate new private key** to download a service account JSON file.
3. Add that JSON (raw single-line or base64-encoded) as a GitHub Repository Secret named `FIREBASE_SERVICE_ACCOUNT` under **Settings → Secrets and variables → Actions**.
4. **Firestore `requested_items` contract:**
   - Collection: `requested_items`
   - Document ID: `<type>_<id>` (e.g., `tv_44933`) so concurrent user requests deduplicate automatically
   - Fields:
     - `id` (`string`, e.g. `"44933"`)
     - `type` (`"tv" | "book" | "anime" | "manga"`)
     - `requestedAt` (`Timestamp`)
   - In your Firebase project's Firestore Security Rules, allow authenticated clients to `create` valid documents in `requested_items` and deny client `read`, `update`, and `delete` (the Admin SDK bypasses rules).
5. **FCM Topics contract:**
   - Clients subscribe to `<type>_<id>` (e.g., `tv_44933`).
   - `sync.ts` broadcasts to that topic whenever an active item's upcoming `nextRelease.date` newly appears (`eventType: "announced"`) or changes (`eventType: "shifted"`).

---

## Extending to Books, Anime, or Manga Later

Implement `MediaProvider` in `src/providers/<name>Provider.ts` and register it inside `createProviders()` in `src/providers/tvmazeProvider.ts`. Both `requested_items` ingestion and daily delta sync will automatically pick up the new media type without changing the JSON schema.
