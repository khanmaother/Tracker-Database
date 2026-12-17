# Frontend Integration Guide (React Web & React Native)

This document specifies everything the React / React Native frontend needs in order to read catalog data from `Tracker-Database`, fetch episode release history, request missing items on demand, and subscribe to release notifications.

> **Shared TypeScript Types:** Copy or import [src/types.ts](../src/types.ts) directly into your frontend project so all JSON parsing and Firestore writes stay strictly typed.

---

## 1. Public Catalog Endpoints (Raw GitHub)

Base URL:
```text
https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/shows
```

| Endpoint | Purpose | When to Fetch |
| :--- | :--- | :--- |
| `/meta.json` | Counts, per-bucket SHA-256 hashes, `platforms` summary | **Always check first** on app startup (~1–2 KB) |
| `/releasing.json` | `Running` shows with a scheduled upcoming `nextRelease` | Startup / "Airing Soon" tab (very small) |
| `/active.json` | `Running` shows between seasons (`nextRelease: null`) | Background fetch or when opening "Active" tab |
| `/tbd.json` | `To Be Determined` shows | Background fetch or when opening "TBD" tab |
| `/in-development.json` | `In Development` shows | Background fetch or when opening "Upcoming / In Dev" tab |
| `/completed.json` | `Ended` shows | **Lazy / on-demand only** (do not block startup) |
| `/episodes/<fileId>.json` | Sharded full episode release history (`000.json`–`199.json`) | **On-demand** when a user opens a show's detail screen |

---

## 2. Client Caching Strategy (Web & Mobile)

- **Never bundle `data/shows/*.json` inside your JS bundle** — always `fetch()` at runtime.
- **Never store full buckets in browser `localStorage`** (5 MB cap). Use **IndexedDB** on web (e.g. `idb-keyval`) and **AsyncStorage / MMKV / SQLite** on React Native.
- **Hash-based cache invalidation:**
  1. Fetch `/meta.json` (`cache: "no-cache"`).
  2. Compare `meta.hashes[bucket]` against your locally cached hash for that bucket.
  3. Only re-download `/<bucket>.json` if the hash changed.
- **Keep raw catalog maps out of React `useState`:** Store parsed bucket maps in a module-level cache / IndexedDB and only put the user's tracked items or active filtered view into React state.

---

## 3. Filtering by Platform, Category, Genre, Language, and Country

Every `CatalogItem` in all 5 bucket files includes:
- `platform`: `string | null` (original network or streamer, e.g., `"Netflix"`, `"Apple TV"`, `"HBO Max"`, `"Prime Video"`, `"Disney+"`, `"Hulu"`, `"NBC"`)
- `showType`: `string | null` (category, e.g., `"Scripted"`, `"Animation"`, `"Reality"`, `"Documentary"`, `"Talk Show"`, `"News"`)
- `genres`: `string[]` (genre tags, e.g., `["Drama", "Sci-Fi", "Thriller"]`)
- `language`: `string | null` (e.g., `"English"`, `"Japanese"`, `"Korean"`, `"Spanish"`)
- `country`: `string | null` (ISO 3166-1 alpha-2 code of original network/channel, e.g., `"US"`, `"GB"`, `"JP"`)

`meta.json` also includes pre-computed summary maps (`platforms`, `showTypes`, `genres`) sorted by show count:
```json
"platforms": { "Netflix": 2656, "ABC": 1836, "Prime Video": 1369 },
"showTypes": { "Scripted": 12400, "Reality": 5100, "Animation": 2300 },
"genres": { "Drama": 7800, "Comedy": 6200, "Action": 2900 }
```
Use `Object.keys(meta.platforms)`, `Object.keys(meta.showTypes)`, and `Object.keys(meta.genres)` to populate filter chips/dropdowns immediately without scanning the full bucket files.

---

## 4. Loading Full Episode Release History

When a user opens a show detail page (e.g., `tv_44933`):

1. Check `item.fileId` on the show object from `data/shows/<bucket>.json`.
2. **If `item.fileId !== null` (episodes are cached in `Tracker-Database`):**
   - Fetch `/episodes/${item.fileId}.json` (cache the shard in IndexedDB / AsyncStorage keyed by `item.updatedAt`).
   - Read `shard["tv_44933"].episodes`, where each episode is `{ s, n, t, d }`:
     - `s`: season (`number | null`)
     - `n`: episode number (`number | null`)
     - `t`: episode title (`string`)
     - `d`: release date in `YYYY-MM-DD` (`string | null`)
3. **If `item.fileId === null` (e.g., an uncached `completed` show):**
   - Fetch episodes directly from TVmaze for instant UX:
     `GET https://api.tvmaze.com/shows/${item.id}/episodes`
   - Optionally enqueue an on-demand request (Section 5) so `Tracker-Database` caches that show's episodes on the next daily sync.

---

## 5. Live Autocomplete Search & On-Demand `requested_items` Flow

Because `Tracker-Database` is seeded using [config/tv-filter.json](../config/tv-filter.json) (US-popular platforms) and only pre-caches episodes for non-ended buckets, users may search for shows that are either **not yet in `data/shows/`** or **present with `fileId: null`**.

### Step-by-Step Client Flow
1. **Search bar:** Debounce user input (~300 ms) and query TVmaze directly:
   `GET https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`
2. **When the user tracks a show (`id`, `type: "tv"`):**
   - **Immediate UX (zero waiting):** Render show metadata from the TVmaze search result, fetch `GET https://api.tvmaze.com/shows/${id}/episodes` directly if they open the detail page, save the show to the user's personal Firestore tracking list, and subscribe to FCM topic `tv_${id}`.
   - **Enqueue for `Tracker-Database`:** Check whether `tv_${id}` is missing from your cached `data/shows/` buckets **OR** exists with `fileId === null`. If either is true, write one document to Firestore:
     - **Collection:** `requested_items`
     - **Document ID:** `tv_${id}` *(deterministic ID deduplicates requests across users automatically)*
     - **Document payload:**
       ```ts
       {
         id: String(show.id),
         type: 'tv', // future: 'book' | 'anime' | 'manga'
         requestedAt: serverTimestamp(),
       }
       ```
3. **What happens automatically at the next daily sync (06:00 UTC):**
   - `sync.ts` drains `requested_items` and **intentionally bypasses `config/tv-filter.json`**, so any show a real user tracks is always added regardless of platform, language, or country.
   - If the show was missing, `sync.ts` adds it to the correct bucket (`releasing`, `active`, `tbd`, `in-development`, or `completed`), caches its full episode list into `data/shows/episodes/<id % 200>.json`, and sets `fileId`.
   - If the show was already present with `fileId: null`, `sync.ts` caches its episodes and updates `fileId`.
   - `sync.ts` commits the updated files to GitHub and deletes the processed doc from `requested_items`.

---

## 6. Firebase Responsibilities Split

| Responsibility | Owner |
| :--- | :--- |
| User Auth, profiles, personal tracking lists | **Frontend** |
| Subscribing/unsubscribing FCM topics (`tv_<id>`) | **Frontend** |
| Writing missing / uncached shows to `requested_items` | **Frontend** |
| Reading & deleting `requested_items` | **Tracker-Database** (`firebase-admin`) |
| Broadcasting FCM topic release alerts | **Tracker-Database** (`firebase-admin`) |

### Firestore Security Rules Requirements for `requested_items`
In your Firebase project's `firestore.rules`:
- Allow authenticated users (`request.auth != null`) to `create` a doc in `requested_items/{docId}` only when:
  - `docId == request.resource.data.type + '_' + request.resource.data.id`
  - `request.resource.data.keys().hasOnly(['id', 'type', 'requestedAt'])`
  - `request.resource.data.type in ['tv', 'book', 'anime', 'manga']`
  - `request.resource.data.id is string && request.resource.data.id.size() > 0 && request.resource.data.id.size() <= 64`
- Deny client `read`, `update`, and `delete` (`firebase-admin` in GitHub Actions bypasses security rules).

---

## 7. Push Notifications (FCM Topics Contract)

- **Topic naming:** `<type>_<id>` (for example, `tv_44933`).
  - Subscribe when a user tracks an item (`messaging().subscribeToTopic('tv_44933')`).
  - Unsubscribe when a user untracks an item.
- **When alerts fire:** Daily sync sends a topic broadcast whenever an active show's upcoming `nextRelease.date` newly appears (`eventType: "announced"`) or the same upcoming episode is rescheduled (`eventType: "shifted"`).
- **Incoming FCM payload:**
  ```json
  {
    "notification": {
      "title": "Severance",
      "body": "S3E1 releases on 2026-12-20."
    },
    "data": {
      "itemKey": "tv_44933",
      "type": "tv",
      "id": "44933",
      "releaseDate": "2026-12-20",
      "previousDate": "",
      "eventType": "announced"
    }
  }
  ```
  Use `data.itemKey`, `data.type`, and `data.id` to deep-link directly to the show's detail screen when the user taps the notification.
