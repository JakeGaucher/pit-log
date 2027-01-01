// Pit Log: Firebase project config (R-04 groundwork).
// Leave this as null to keep the app fully offline and account-free; that is how v0.3 ships.
// To connect a project later: Firebase console → Project settings → Your apps → Web app → copy the
// firebaseConfig object here, e.g. self.PITLOG_FIREBASE = { apiKey: '…', authDomain: '…', projectId: '…', appId: '…' };
// These values are not secrets. Access is controlled by firestore.rules and the Auth settings.
// After changing this file, bump VERSION in sw.js so phones pick it up.
self.PITLOG_FIREBASE = null;
