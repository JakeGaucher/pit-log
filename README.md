# Pit Log

Personal vehicle maintenance tracker. Static PWA (no backend, no account); data lives on the phone.

## Files
| File | What |
|---|---|
| `index.html`, `app.css`, `app.js` | The app UI |
| `core.js` | Data logic: migration, oil sticker, search, mileage, build sheet, import/export, sync merge. No DOM. |
| `sync.js` | Account + cloud sync adapter (Firebase Auth + Firestore). **Not switched on yet.** |
| `firebase-config.js` | Firebase project config. `null` = offline only (how it ships). |
| `firestore.rules` | Firestore security rules to paste into the Firebase console when accounts go live |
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

## Accounts (groundwork, not live)
Nothing below is needed to use the app. When it's time to switch accounts on:
1. Create a Firebase project. For the Firestore location, pick `northamerica-northeast1` (Montréal) to keep data in Canada.
2. **Authentication → Sign-in method:** enable Google. Apple sign-in needs an Apple Developer account.
3. **Authentication → Settings → Authorized domains:** add `jakegaucher.github.io`.
4. **Firestore Database → Rules:** paste `firestore.rules` and publish.
5. **Project settings → Your apps → Web app:** copy the config into `firebase-config.js`, then bump the version in `sw.js`.
6. A later release wires the sign-in UI to `PitSync.signIn()` / `PitSync.syncNow()`.

## Hidden dev panel
Setup → tap the version line 5 times. Free/Pro toggle, per-feature Pro gates (all off by default), test date, sample data, account preview.
