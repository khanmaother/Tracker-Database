# Tracker-Database — Next Steps & Launch Checklist

All core scaffolding, pipeline scripts, validation, and GitHub Actions workflow files are complete (see [completed.md](./completed.md)).

## Launch Steps

- [x] **Run full initial catalog seed** (Completed — 92,079 shows: 21,846 active at 4.88 MB, 70,233 completed at 15.09 MB; `npm run validate` passed)
- [ ] **Create public GitHub repository & push initial commit**
  - Create a public GitHub repository named `Tracker-Database`.
  - Add remote and push `main` (`git add . && git commit -m "feat: initial Tracker-Database pipeline and catalog" && git push -u origin main`).
- [ ] **Configure Firebase backend touchpoints (Spark free plan)**
  - Enable **Cloud Firestore** and **Cloud Messaging (FCM)** in the Firebase Console.
  - Generate a Firebase Admin Service Account private key JSON (**Project Settings → Service accounts → Generate new private key**).
  - Store the JSON (minified single-line or base64-encoded) as a GitHub Repository Secret named `FIREBASE_SERVICE_ACCOUNT` (**Settings → Secrets and variables → Actions**).
  - In your Firebase project's Firestore Security Rules, allow authenticated clients to `create` valid docs in `requested_items` (`docId: <type>_<id>`, fields: `id`, `type`, `requestedAt`) and deny client `read`/`update`/`delete`.
- [ ] **Verify GitHub Actions workflow**
  - Open **Actions → Daily Catalog Sync → Run workflow**.
  - Run once with `dry_run: true` and verify logs are clean.
  - Run once with `dry_run: false` and confirm conditional commit behavior works cleanly.
- [ ] **Verify public Raw GitHub URLs**
  - Confirm valid JSON responses from:
    - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/meta.json`
    - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/active.json`
    - `https://raw.githubusercontent.com/khanmaother/Tracker-Database/main/data/completed.json`

## Future Expansion Steps (Post-v1)

- [ ] **Add Books provider (`type: "book"`)** — Implement `MediaProvider` in `src/providers/` (e.g., Open Library / Hardcover / Google Books) and register it in `createProviders()`.
- [ ] **Add Anime / Manga providers (`type: "anime" | "manga"`)** — Implement `MediaProvider` and register in `createProviders()`.
- [ ] **Share schema types with frontend** — Import or copy `src/types.ts` into the React Native / web app so client catalog parsing and `requested_items` writes stay strictly typed.
