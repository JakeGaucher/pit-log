# Pit Log

Personal vehicle maintenance tracker. Static PWA (no backend, no account); data lives on the phone.

## Files
| File | What |
|---|---|
| `index.html`, `app.css`, `app.js` | The app UI |
| `core.js` | Data logic: migration, oil sticker, search, mileage, build sheet, import/export, sync merge. No DOM. |
| `sync.js` | Account + cloud sync adapter (Firebase Auth + Firestore) |
| `firebase-config.js` | Firebase project config. `null` = offline only (how it ships). |
| `vendor/firebase-13.5.1.js` | Firebase SDK (only the parts used), bundled from npm with esbuild. Loaded only for accounts. |
| `firestore.rules` | Firestore security rules to paste into the Firebase console |
| `icons/` | `app.svg` is the source; the PNGs are rendered from it |
| `sw.js` | Service worker: offline cache + "New version available" update flow |
| `tests/run-tests.js` | Migration, behaviour and sync-merge tests (Node, no dependencies) |

## Releasing
1. Bump `VERSION` in `sw.js` **and** `APP_VERSION` in `app.js` (same number).
2. Run the tests: `node tests/run-tests.js` (add `path/to/pitlog-backup.json` to also test a real export).
3. Merge to `main` (or upload the files). Phones show "New version available — Reload" the next time they open the app.

## Storage
- v0.3+ stores data in `localStorage["pitlog.v3"]` (schemaVersion 3).
- On first launch it migrates the newest older copy (`pitlog.v2`, else v0.1's `pitlog.data`) and **never writes those keys again**, so they stay as rollback copies. If storage ever fills up, those copies are removed automatically to make room.
- Every record has `updatedAt`, and deletes are kept as `tombstones`, so data is ready for sync.
- Backups are always called `pitlog-backup.json` and include `exportedAt`. Importing runs the same `migrate()` and refuses files from a newer version.

## Accounts and sync (optional)
Email and password sign-in (Firebase Auth) with a cloud copy in Firestore. Hidden while `firebase-config.js` is `null`. The app always works offline and without an account.

Setup, once:
1. Create a Firebase project (free Spark plan).
2. **Security → Authentication → Sign-in method:** enable Email/password. In **Settings → Authorized domains**, add `jakegaucher.github.io`.
3. **Databases & Storage → Firestore → Add database:** Standard edition, ID `(default)`, location `northamerica-northeast1` (permanent), Production mode.
4. **Firestore → Rules:** paste `firestore.rules` and publish.
5. **Project settings → Your apps → Web app:** copy the config into `firebase-config.js`, then bump the version.

Google sign-in is deliberately left out: Firebase's redirect flow is blocked in Safari for apps hosted outside Firebase, and popups are unreliable in Home Screen apps.

How it syncs: on open, on returning to the app, and about 4 seconds after a change. Only documents newer than the last sync are read. The newest edit of a record wins; deletes are carried as tombstones.

## Hidden dev panel
Setup → tap the version line 5 times. Free/Pro toggle, per-feature Pro gates (all off by default), test date, sample data, sync details.
