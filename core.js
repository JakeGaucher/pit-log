/* Pit Log core — pure data logic shared by the app and the Node test script.
 * No DOM access in this file. Every function that depends on "today" takes it as a parameter. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PitCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCHEMA = 3;
  const KEY_V1 = 'pitlog.data';   // written by v0.1 only
  const KEY_V2 = 'pitlog.v2';     // written by v0.2 only
  const KEY_V3 = 'pitlog.v3';     // v0.3+; older keys are read once and never written again
  const COLLECTIONS = ['vehicles', 'services', 'buildSheet', 'odometerLogs'];

  class SchemaError extends Error {
    constructor(msg, code) { super(msg); this.name = 'SchemaError'; this.code = code; }
  }

  // ---------- dates ----------
  const parseDate = s => { if (!s) return null; const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function addMonths(s, m) {
    const d = parseDate(s); if (!d) return null;
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + Number(m));
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return isoDate(d);
  }
  // Calendar-day difference; uses UTC so DST changes don't produce fractional days.
  const dayNum = s => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
  const daysBetween = (a, b) => dayNum(b) - dayNum(a);
  const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return isoDate(d); };

  // ---------- schema / migration (R-01) ----------
  const randomId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  function blank(opts = {}) {
    return { schemaVersion: SCHEMA, settings: { entitlement: 'free', deviceId: (opts.newId || randomId)(), account: null },
      vehicles: [], services: [], buildSheet: [], odometerLogs: [], tombstones: [] };
  }

  const isObj = x => x && typeof x === 'object' && !Array.isArray(x);

  // v1 → v2: additive only. Existing objects are spread, so unknown fields survive.
  function step1to2(d) {
    const settings = isObj(d.settings) ? d.settings : {};
    return {
      ...d,
      schemaVersion: Math.max(2, Number(d.schemaVersion) || 1),
      settings: { ...settings, entitlement: settings.entitlement === 'pro' ? 'pro' : (settings.entitlement || 'free') },
      vehicles: (Array.isArray(d.vehicles) ? d.vehicles : []).map(v => ({ ...v, purchase: v.purchase === undefined ? null : v.purchase })),
      services: (Array.isArray(d.services) ? d.services : []).map(s => ({
        ...s,
        title: s.title === undefined ? null : s.title,
        parts: (Array.isArray(s.parts) ? s.parts : []).map(p => ({ ...p, showOnBuild: p.showOnBuild === undefined ? false : p.showOnBuild })),
      })),
      buildSheet: Array.isArray(d.buildSheet) ? d.buildSheet : [],
      odometerLogs: Array.isArray(d.odometerLogs) ? d.odometerLogs : [],
    };
  }

  // v2 → v3: sync groundwork. Every record gets updatedAt; deletes are recorded as tombstones;
  // each install gets a deviceId. Additive only.
  function step2to3(d, opts) {
    const now = opts.now || new Date().toISOString();
    const stamp = r => ({ ...r, updatedAt: r.updatedAt || r.createdAt || now });
    const out = { ...d, schemaVersion: 3,
      settings: { ...d.settings, deviceId: d.settings.deviceId || (opts.newId || randomId)(), account: d.settings.account === undefined ? null : d.settings.account },
      tombstones: Array.isArray(d.tombstones) ? d.tombstones : [] };
    for (const k of COLLECTIONS) out[k] = d[k].map(stamp);
    return out;
  }

  /** Upgrade any known data shape to the current schema. Throws SchemaError on unusable or newer files.
   *  opts.now / opts.newId make the output deterministic (tests); defaults are the clock and a random id. */
  function migrate(data, opts = {}) {
    if (!isObj(data)) throw new SchemaError('Not a Pit Log backup (expected a JSON object).', 'invalid');
    if (!('vehicles' in data) && !('services' in data)) throw new SchemaError('Not a Pit Log backup (no vehicles or services).', 'invalid');
    let v = data.schemaVersion == null ? 1 : Number(data.schemaVersion);
    if (!Number.isFinite(v) || v < 1) throw new SchemaError(`Unknown schemaVersion "${data.schemaVersion}".`, 'invalid');
    if (v > SCHEMA) throw new SchemaError(`This backup was made by a newer version of Pit Log (data v${v}; this app reads up to v${SCHEMA}). Update the app first.`, 'newer');
    let d = data;
    if (v === 1) { d = step1to2(d); v = 2; }
    if (v === 2) { d = step2to3(step1to2(d), opts); v = 3; }
    else if (d === data) d = step2to3(step1to2(d), opts); // v3 input: fill any missing defaults (no-op when complete)
    return d;
  }

  // ---------- queries ----------
  const servicesFor = (db, id) => db.services.filter(s => s.vehicleId === id);
  const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '') || (Number(b.odometer) || 0) - (Number(a.odometer) || 0);

  function currentOdo(db, v) {
    const vals = [Number(v.odometer) || 0];
    for (const s of db.services) if (s.vehicleId === v.id) vals.push(Number(s.odometer) || 0);
    for (const l of db.odometerLogs || []) if (l.vehicleId === v.id) vals.push(Number(l.odometer) || 0);
    return Math.max(0, ...vals);
  }

  function oilStatus(db, v, today) {
    const last = servicesFor(db, v.id).filter(s => s.type === 'oil').sort(byDateDesc)[0];
    if (!last) return null;
    const intDist = Number(v.oilIntervalDist) || 8000;
    const intMo = Number(v.oilIntervalMonths) || 6;
    const dueOdo = (Number(last.odometer) || 0) + intDist;
    const dueDate = addMonths(last.date, intMo);
    const odoNow = currentOdo(db, v);
    const distUsed = last.odometer ? (odoNow - Number(last.odometer)) / intDist : 0;
    const totalDays = daysBetween(last.date, dueDate) || 1;
    const timeUsed = daysBetween(last.date, today) / totalDays;
    const used = Math.max(distUsed, timeUsed);
    const kmLeft = dueOdo - odoNow;
    const daysLeft = daysBetween(today, dueDate);
    let state = 'ok';
    if (used >= 1) state = 'overdue';
    else if (used >= 0.85) state = 'soon';
    return { last, dueOdo, dueDate, odoNow, used, kmLeft, daysLeft, state };
  }

  // F-01: Repair / Other / Upgrade entries are named after their parts unless a title is set.
  const NAMED_BY_PARTS = ['repair', 'other', 'upgrade'];
  function entryTitle(s, typeLabel) {
    if (s.title && String(s.title).trim()) return String(s.title).trim();
    if (NAMED_BY_PARTS.includes(s.type)) {
      const named = (s.parts || []).map(p => (p.name || p.partNo || '').trim()).filter(Boolean);
      if (named.length) return named[0] + (named.length > 1 ? ` +${named.length - 1} more` : '');
    }
    return typeLabel(s.type);
  }

  const haystack = (s, typeLabel) => [...(s.parts || []).flatMap(p => [p.name, p.partNo]), s.notes, s.shop, typeLabel(s.type), s.title]
    .join(' ').toLowerCase();
  /** cache (optional): a Map the caller clears whenever data changes; avoids rebuilding search text per keystroke. */
  function filterServices(db, f, typeLabel, cache) {
    const q = (f.q || '').trim().toLowerCase();
    return db.services.filter(s => {
      if (f.vehicle && f.vehicle !== 'all' && s.vehicleId !== f.vehicle) return false;
      if (f.type && f.type !== 'all' && s.type !== f.type) return false;
      if (q) {
        let hay = cache && cache.get(s);
        if (hay === undefined) { hay = haystack(s, typeLabel); if (cache) cache.set(s, hay); }
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort(byDateDesc);
  }

  // ---------- mileage (F-26) ----------
  /** All dated odometer readings for a vehicle: services, odometer logs, purchase. One per date (highest). */
  function odometerReadings(db, v) {
    const raw = [];
    for (const s of db.services) if (s.vehicleId === v.id && s.date && s.odometer !== '' && s.odometer != null && !isNaN(s.odometer))
      raw.push({ date: s.date, odo: Number(s.odometer), src: 'service', id: s.id });
    for (const l of db.odometerLogs || []) if (l.vehicleId === v.id && l.date && l.odometer !== '' && l.odometer != null)
      raw.push({ date: l.date, odo: Number(l.odometer), src: 'log', id: l.id });
    if (v.purchase && v.purchase.date && v.purchase.odometer !== '' && v.purchase.odometer != null)
      raw.push({ date: v.purchase.date, odo: Number(v.purchase.odometer), src: 'purchase' });
    const byDate = new Map();
    for (const r of raw) if (!byDate.has(r.date) || byDate.get(r.date).odo < r.odo) byDate.set(r.date, r);
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  /** Distance per month ("YYYY-MM") or year ("YYYY"), spread linearly across days between readings.
   *  Segments where the odometer goes backwards are ignored. */
  function mileageBuckets(readings, mode) {
    const out = {};
    const keyOf = iso => mode === 'year' ? iso.slice(0, 4) : iso.slice(0, 7);
    for (let i = 1; i < readings.length; i++) {
      const a = readings[i - 1], b = readings[i];
      const days = daysBetween(a.date, b.date), dist = b.odo - a.odo;
      if (days <= 0 || dist < 0) continue;
      const rate = dist / days;
      let cur = a.date;
      while (daysBetween(cur, b.date) > 0) {
        const d = parseDate(cur);
        const nextMonth = isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 1));
        const segEnd = daysBetween(nextMonth, b.date) > 0 ? nextMonth : b.date;
        const k = keyOf(cur);
        out[k] = (out[k] || 0) + rate * daysBetween(cur, segEnd);
        cur = segEnd;
      }
    }
    return out;
  }

  /** Average distance/day over readings within the last `windowDays` (needs ≥2 readings spanning ≥14 days). */
  function avgPerDay(readings, today, windowDays = 365) {
    const from = addDays(today, -windowDays);
    let r = readings.filter(x => x.date >= from && x.date <= today);
    if (r.length < 2) r = readings.slice(-2);
    if (r.length < 2) return null;
    const a = r[0], b = r[r.length - 1];
    const days = daysBetween(a.date, b.date);
    if (days < 14 || b.odo < a.odo) return null;
    return (b.odo - a.odo) / days;
  }

  // ---------- build sheet (F-02) ----------
  /** Make build-sheet rows match the service's ticked parts. User-entered brand / notes / removedDate are kept. */
  function syncBuildFromService(db, s, uid, nowIso) {
    if (!db.tombstones) db.tombstones = [];
    const ticked = (s.parts || []).filter(p => p.showOnBuild && p.id && (p.name || p.partNo));
    const keep = new Set();
    for (const p of ticked) {
      let row = db.buildSheet.find(r => r.sourceServiceId === s.id && r.sourcePartId === p.id);
      if (!row) {
        row = { id: uid(), vehicleId: s.vehicleId, name: '', brand: '', partNo: '', installedDate: null, installedOdo: null,
                removedDate: null, notes: '', sourceServiceId: s.id, sourcePartId: p.id, createdAt: nowIso };
        db.buildSheet.push(row);
      }
      const next = { vehicleId: s.vehicleId, name: p.name || p.partNo, partNo: p.partNo || '',
        installedDate: s.date || null, installedOdo: s.odometer === '' ? null : s.odometer };
      if (Object.keys(next).some(k => row[k] !== next[k]) || !row.updatedAt) { Object.assign(row, next); row.updatedAt = nowIso; }
      keep.add(row.id);
    }
    for (const r of db.buildSheet) if (r.sourceServiceId === s.id && !keep.has(r.id)) bury(db, 'buildSheet', r.id, nowIso);
    db.buildSheet = db.buildSheet.filter(r => r.sourceServiceId !== s.id || keep.has(r.id));
  }

  // ---------- sync groundwork (R-04) ----------
  /** Record a delete so a future sync can propagate it. */
  function bury(db, collection, id, nowIso) {
    if (!db.tombstones) db.tombstones = [];
    const t = db.tombstones.find(x => x.collection === collection && x.id === id);
    if (t) { if (t.deletedAt < nowIso) t.deletedAt = nowIso; }
    else db.tombstones.push({ collection, id, deletedAt: nowIso });
  }

  /** JSON with sorted keys: Firestore returns fields in its own order, so plain JSON can't be compared. */
  const canon = x => JSON.stringify(x, (k, v) => isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(q => [q, v[q]])) : v);

  /** Merge two copies of the data (e.g. this phone and the cloud). Per record the newest updatedAt wins
   *  (ties broken deterministically); a tombstone removes a record unless the record was edited after the delete.
   *  Settings are device-specific and always come from `local`. Pure: inputs are not changed. */
  function mergeForSync(local, remote) {
    const key = t => t.collection + '\u0000' + t.id;
    const tomb = new Map();
    for (const t of [...(local.tombstones || []), ...(remote.tombstones || [])]) {
      const k = key(t), cur = tomb.get(k);
      if (!cur || cur.deletedAt < t.deletedAt) tomb.set(k, { ...t });
    }
    const out = { ...local, tombstones: [] };
    for (const c of COLLECTIONS) {
      const byId = new Map();
      for (const r of [...(local[c] || []), ...(remote[c] || [])]) {
        const cur = byId.get(r.id);
        if (!cur) { byId.set(r.id, r); continue; }
        const a = cur.updatedAt || '', b = r.updatedAt || '';
        if (b > a || (b === a && canon(r) > canon(cur))) byId.set(r.id, r);
      }
      out[c] = [...byId.values()].filter(r => {
        const t = tomb.get(c + '\u0000' + r.id);
        return !t || (r.updatedAt || '') > t.deletedAt;
      }).sort((x, y) => { // creation order, as the app shows it; same result on every device
        const a = (x.createdAt || '') + '\u0000' + x.id, b = (y.createdAt || '') + '\u0000' + y.id;
        return a < b ? -1 : a > b ? 1 : 0;
      });
    }
    out.tombstones = [...tomb.values()].sort((x, y) => key(x) < key(y) ? -1 : 1);
    return out;
  }

  // ---------- import / export ----------
  const DATA_LISTS = COLLECTIONS;

  /** Replace: incoming data wins; this device's settings (entitlement, last backup, deviceId, account) are kept. */
  function replaceData(local, incoming) {
    return { ...incoming, settings: { ...incoming.settings, ...local.settings } };
  }
  /** Merge: add records whose id isn't on this device; existing records are left untouched. */
  function mergeData(local, incoming) {
    const out = { ...local };
    const added = {};
    for (const k of DATA_LISTS) {
      const have = new Set((local[k] || []).map(x => x.id));
      const extra = (incoming[k] || []).filter(x => !have.has(x.id));
      out[k] = [...(local[k] || []), ...extra];
      added[k] = extra.length;
    }
    return { data: out, added };
  }
  function exportPayload(db, nowIso) {
    const { exportedAt, ...rest } = db;
    // The signed-in account belongs to this phone, not to the backup file.
    return { ...rest, settings: { ...rest.settings, account: null, ...(rest.settings && rest.settings.lastUid ? { lastUid: null } : {}) }, exportedAt: nowIso };
  }

  return {
    SCHEMA, KEY_V1, KEY_V2, KEY_V3, COLLECTIONS, SchemaError,
    parseDate, isoDate, addMonths, addDays, daysBetween,
    blank, migrate, servicesFor, byDateDesc, currentOdo, oilStatus, entryTitle, filterServices,
    odometerReadings, mileageBuckets, avgPerDay, syncBuildFromService, replaceData, mergeData, exportPayload,
    bury, mergeForSync, canon, haystack,
  };
});
