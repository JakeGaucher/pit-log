/* Pit Log account + cloud sync adapter: Firebase Auth (email/password) + Cloud Firestore.
 *
 * The Firebase SDK is only downloaded when firebase-config.js contains a config. With null, the app makes no network calls.
 * Uses Firestore "lite" (plain requests, no background connection), so an offline call fails fast instead of hanging.
 *
 * Firestore layout (one document per record):
 *   users/{uid}/{vehicles|services|buildSheet|odometerLogs}/{id}
 *   users/{uid}/tombstones/{collection}__{id}
 * Each document also carries `syncedAt` (server time). Later syncs read only documents newer than the last one seen.
 * Settings stay on the device. Merge rules live in core.js mergeForSync().
 */
(function (root) {
  'use strict';
  const SDK = '13.5.1';
  const BASE = `https://www.gstatic.com/firebasejs/${SDK}`;
  const cfg = () => root.PITLOG_FIREBASE || null;
  let loading = null;

  function status() {
    const c = cfg();
    return { configured: !!c, sdk: SDK, projectId: c ? c.projectId || '?' : null };
  }

  function load() {
    if (!cfg()) return Promise.reject(new Error('Firebase is not configured.'));
    if (!loading) loading = (async () => {
      const [app, A, F] = await Promise.all([
        import(`${BASE}/firebase-app.js`), import(`${BASE}/firebase-auth.js`), import(`${BASE}/firebase-firestore-lite.js`)]);
      const a = app.initializeApp(cfg());
      const auth = A.initializeAuth(a, { persistence: [A.indexedDBLocalPersistence, A.browserLocalPersistence] });
      return { auth, A, db: F.getFirestore(a), F };
    })().catch(e => { loading = null; throw e; });
    return loading;
  }

  // ---------- account ----------
  const slim = u => u ? { uid: u.uid, email: u.email } : null;
  async function currentUser() { const f = await load(); await f.auth.authStateReady(); return slim(f.auth.currentUser); }
  async function signUp(email, password) { const f = await load(); return slim((await f.A.createUserWithEmailAndPassword(f.auth, email, password)).user); }
  async function signIn(email, password) { const f = await load(); return slim((await f.A.signInWithEmailAndPassword(f.auth, email, password)).user); }
  async function resetPassword(email) { const f = await load(); await f.A.sendPasswordResetEmail(f.auth, email); }
  async function signOut() { const f = await load(); await f.A.signOut(f.auth); }

  /** Delete every cloud record, then the account. Asks for the password again, as Firebase requires a recent sign-in. */
  async function deleteAccount(password) {
    const f = await load(), F = f.F;
    await f.auth.authStateReady();
    const u = f.auth.currentUser;
    if (!u) throw Object.assign(new Error('Not signed in'), { code: 'auth/no-current-user' });
    await f.A.reauthenticateWithCredential(u, f.A.EmailAuthProvider.credential(u.email, password));
    const w = writer(f);
    for (const c of [...root.PitCore.COLLECTIONS, 'tombstones']) {
      const snap = await F.getDocs(F.collection(f.db, 'users', u.uid, c));
      for (const d of snap.docs) await w.del(d.ref);
    }
    await w.done();
    await f.A.deleteUser(u);
  }

  // ---------- sync ----------
  const clean = r => JSON.parse(JSON.stringify(r)); // Firestore rejects undefined
  const tombId = t => t.collection + '__' + t.id;

  // Batched writes, kept under Firestore's 500-operation limit (a server timestamp can count as its own operation).
  function writer(f) {
    let batch = f.F.writeBatch(f.db), n = 0, total = 0;
    const step = async () => { total++; if (++n >= 200) { await batch.commit(); batch = f.F.writeBatch(f.db); n = 0; } };
    return {
      set: (ref, data) => { batch.set(ref, { ...clean(data), syncedAt: f.F.serverTimestamp() }); return step(); },
      del: ref => { batch.delete(ref); return step(); },
      done: async () => { if (n) await batch.commit(); return total; },
    };
  }

  /** Records changed since `cursor`, or everything when cursor is null.
   *  cursor = { collection: [seconds, nanoseconds] }: the newest server time seen in EACH collection, at full precision.
   *  Per collection, because the queries run at slightly different moments; exact, so idle syncs re-read nothing. */
  async function pull(uid, cursor) {
    const f = await load(), F = f.F;
    const names = [...root.PitCore.COLLECTIONS, 'tombstones'];
    const out = { cursor: { ...(cursor || {}) }, reads: 0 };
    const snaps = await Promise.all(names.map(c => {
      const col = F.collection(f.db, 'users', uid, c), at = cursor && cursor[c];
      return F.getDocs(at ? F.query(col, F.where('syncedAt', '>', new F.Timestamp(at[0], at[1]))) : col);
    }));
    names.forEach((c, i) => {
      out[c] = snaps[i].docs.map(d => {
        const { syncedAt: t, ...r } = d.data();
        const cur = out.cursor[c];
        if (t && (!cur || t.seconds > cur[0] || (t.seconds === cur[0] && t.nanoseconds > cur[1]))) out.cursor[c] = [t.seconds, t.nanoseconds];
        return r;
      });
      out.reads += out[c].length;
    });
    return out;
  }

  /** pull → merge → push. `local` must be a private copy. `since` = start time of this phone's last sync (null = compare everything).
   *  Returns merged data and the new cursor; the caller saves them. */
  async function sync(uid, local, { cursor = null, since = null } = {}) {
    const C = root.PitCore, f = await load(), F = f.F;
    const remote = await pull(uid, cursor);
    const merged = C.mergeForSync(local, remote);
    const ref = (c, id) => F.doc(f.db, 'users', uid, c, id);
    const full = !cursor || !since;
    const w = writer(f);
    for (const c of C.COLLECTIONS) {
      const seen = new Map(remote[c].map(r => [r.id, r]));
      for (const r of merged[c]) {
        const cloud = seen.get(r.id);
        if (cloud ? C.canon(cloud) !== C.canon(r) : (full || (r.updatedAt || '') >= since)) await w.set(ref(c, r.id), r);
      }
    }
    const alive = Object.fromEntries(C.COLLECTIONS.map(c => [c, new Set(merged[c].map(r => r.id))]));
    const seenT = new Map(remote.tombstones.map(t => [tombId(t), t]));
    for (const t of merged.tombstones) {
      const cloud = seenT.get(tombId(t));
      if (cloud ? cloud.deletedAt !== t.deletedAt : (full || t.deletedAt >= since)) {
        await w.set(ref('tombstones', tombId(t)), t);
        if (alive[t.collection] && !alive[t.collection].has(t.id)) await w.del(ref(t.collection, t.id));
      } else if (alive[t.collection] && !alive[t.collection].has(t.id) && remote[t.collection].some(r => r.id === t.id)) {
        await w.del(ref(t.collection, t.id));
      }
    }
    return { merged, cursor: remote.cursor, reads: remote.reads, writes: await w.done() };
  }

  const MESSAGES = {
    'auth/invalid-credential': 'Wrong email or password.',
    'auth/wrong-password': 'Wrong email or password.',
    'auth/user-not-found': 'Wrong email or password.',
    'auth/email-already-in-use': 'That email already has an account. Sign in instead.',
    'auth/invalid-email': 'That email address doesn’t look right.',
    'auth/weak-password': 'Pick a longer password.',
    'auth/password-does-not-meet-requirements': 'Pick a stronger password.',
    'auth/too-many-requests': 'Too many tries. Wait a few minutes, or reset your password.',
    'auth/network-request-failed': 'No connection. Try again when you’re online.',
    'auth/operation-not-allowed': 'Email sign-in isn’t switched on in the Firebase project.',
    'permission-denied': 'The cloud refused access. Check the Firestore rules are published.',
    'resource-exhausted': 'Cloud limit reached for today. Your data is safe on this phone.',
    'unavailable': 'No connection. Your data is safe on this phone.',
  };
  function explain(e) {
    const code = String((e && e.code) || '').replace(/^firestore\//, '');
    if (MESSAGES[code]) return MESSAGES[code];
    if ((root.navigator && root.navigator.onLine === false) || /import|fetch|load failed/i.test((e && e.message) || '')) return MESSAGES.unavailable;
    return 'Something went wrong' + (code ? ` (${code})` : '') + '. Your data is safe on this phone.';
  }

  root.PitSync = { SDK, status, currentUser, signUp, signIn, resetPassword, signOut, deleteAccount, pull, sync, explain };
})(typeof self !== 'undefined' ? self : this);
