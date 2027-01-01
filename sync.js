/* Pit Log account + sync adapter (R-04 groundwork, v0.3).
 *
 * NOT switched on in v0.3: nothing in the app calls signIn/syncNow yet, and the Firebase SDK is only
 * downloaded if firebase-config.js contains a config. With the default (null) the app makes no network calls.
 * This file has not been run against a live Firebase project yet; test it when the project exists.
 *
 * Firestore layout (one document per record, so each stays far under the 1 MiB limit):
 *   users/{uid}/vehicles/{id}      users/{uid}/services/{id}
 *   users/{uid}/buildSheet/{id}    users/{uid}/odometerLogs/{id}
 *   users/{uid}/tombstones/{collection}__{id}
 * Settings stay on the device (they are device-specific). Merge rules live in core.js mergeForSync().
 */
(function (root) {
  'use strict';
  const SDK = '13.5.1';
  const BASE = `https://www.gstatic.com/firebasejs/${SDK}`;
  const COLLECTIONS = ['vehicles', 'services', 'buildSheet', 'odometerLogs'];
  const cfg = () => root.PITLOG_FIREBASE || null;
  let fb = null;

  function status() {
    const c = cfg();
    return c ? { provider: 'firebase', configured: true, sdk: SDK, projectId: c.projectId || '?' } : { provider: 'local', configured: false, sdk: SDK };
  }

  async function load() {
    if (fb) return fb;
    if (!cfg()) throw new Error('Firebase is not configured (firebase-config.js is null).');
    const [app, auth, fs] = await Promise.all([
      import(`${BASE}/firebase-app.js`), import(`${BASE}/firebase-auth.js`), import(`${BASE}/firebase-firestore.js`)]);
    const a = app.initializeApp(cfg());
    fb = { app: a, auth: auth.getAuth(a), A: auth, db: fs.getFirestore(a), F: fs };
    return fb;
  }

  async function onUser(cb) { const f = await load(); return f.A.onAuthStateChanged(f.auth, cb); }

  /** method: 'google' | 'apple'. Home Screen web apps on iOS handle popups poorly, so they use a redirect. */
  async function signIn(method = 'google') {
    const f = await load();
    const provider = method === 'apple' ? new f.A.OAuthProvider('apple.com') : new f.A.GoogleAuthProvider();
    const standalone = root.navigator && (root.navigator.standalone || root.matchMedia('(display-mode: standalone)').matches);
    return standalone ? f.A.signInWithRedirect(f.auth, provider) : f.A.signInWithPopup(f.auth, provider);
  }
  async function signOut() { const f = await load(); return f.A.signOut(f.auth); }

  const clean = r => JSON.parse(JSON.stringify(r)); // Firestore rejects undefined values

  /** Read everything for this user, shaped like local data (minus settings). */
  async function pull(uid) {
    const f = await load();
    const out = { vehicles: [], services: [], buildSheet: [], odometerLogs: [], tombstones: [] };
    for (const c of Object.keys(out)) {
      const snap = await f.F.getDocs(f.F.collection(f.db, 'users', uid, c));
      snap.forEach(d => out[c].push(d.data()));
    }
    return out;
  }

  /** Write records (and tombstones) that differ from `remote`. Batches stay under Firestore's 500-write limit. */
  async function push(uid, merged, remote) {
    const f = await load(), F = f.F;
    const have = {};
    for (const c of [...COLLECTIONS, 'tombstones']) have[c] = new Map((remote[c] || []).map(r => [c === 'tombstones' ? r.collection + '__' + r.id : r.id, r]));
    let batch = F.writeBatch(f.db), n = 0, total = 0;
    const step = async () => { n++; total++; if (n >= 450) { await batch.commit(); batch = F.writeBatch(f.db); n = 0; } };
    for (const c of COLLECTIONS) for (const r of merged[c]) {
      const cur = have[c].get(r.id);
      if (!cur || cur.updatedAt !== r.updatedAt) { batch.set(F.doc(f.db, 'users', uid, c, r.id), clean(r)); await step(); }
    }
    for (const t of merged.tombstones || []) {
      const key = t.collection + '__' + t.id, cur = have.tombstones.get(key);
      if (!cur || cur.deletedAt !== t.deletedAt) { batch.set(F.doc(f.db, 'users', uid, 'tombstones', key), clean(t)); await step(); }
      if (have[t.collection] && have[t.collection].has(t.id) && !merged[t.collection].some(r => r.id === t.id)) {
        batch.delete(F.doc(f.db, 'users', uid, t.collection, t.id)); await step();
      }
    }
    if (n) await batch.commit();
    return total;
  }

  /** Full sync: pull → merge (core.js) → push what changed → return merged data for the caller to save. */
  async function syncNow(uid, local, core) {
    const remote = await pull(uid);
    const merged = core.mergeForSync(local, remote);
    const writes = await push(uid, merged, remote);
    merged.settings = { ...merged.settings, account: { ...(merged.settings.account || {}), uid, lastSyncAt: new Date().toISOString() } };
    return { merged, writes };
  }

  root.PitSync = { SDK, status, load, onUser, signIn, signOut, pull, push, syncNow };
})(typeof self !== 'undefined' ? self : this);
