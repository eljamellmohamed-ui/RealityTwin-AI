// Local-first repository on IndexedDB.
// - One object store per entity type (2.0 kept everything in a single JSON key).
// - Every mutation writes the entity AND its audit entry in ONE transaction, so
//   the audit chain cannot silently diverge from the data.
// - Scan source files are stored byte-exact as blobs, keyed by id, with SHA-256.
// - Backup = ZIP(workspace.json + blobs/*) optionally AES-GCM encrypted.
// STATUS: production-candidate for single-device use. Multi-device sync is
// designed (docs/03_ARCHITECTURE.md §Sync) but not implemented.
import { appendAudit, verifyAudit, sha256Hex, assertCan, encryptBytes, decryptBytes, isEncrypted } from '../core/security.js';
import { createZip, readZip } from '../core/zip.js';

export const DB_NAME = 'RealityTwinAI_3';
export const DB_VERSION = 2; // v2: project controls (tasks, dailyReports, expenses, payments)
export const ENTITY_STORES = ['projects', 'facilities', 'areas', 'systems', 'assets', 'scans', 'inspections', 'measurements', 'users', 'tasks', 'dailyReports', 'expenses', 'payments'];
const INDEXES = {
  facilities: ['projectId'], areas: ['facilityId'], systems: ['areaId'], assets: ['systemId', 'areaId', 'tag'],
  scans: ['assetId', 'sha256'], inspections: ['assetId'], measurements: ['scanId'],
  tasks: ['projectId'], dailyReports: ['projectId'], expenses: ['projectId'], payments: ['projectId'],
};

const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('transaction aborted')); });

export const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export class Repo {
  constructor() { this.db = null; this.user = null; this.chainTail = null; this.queue = Promise.resolve(); this.listeners = new Set(); }

  async open(name = DB_NAME) {
    this.db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(name, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ENTITY_STORES) {
          if (d.objectStoreNames.contains(s)) continue;
          const os = d.createObjectStore(s, { keyPath: 'id' });
          for (const ix of INDEXES[s] || []) os.createIndex(ix, ix);
        }
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('audit')) d.createObjectStore('audit', { keyPath: 'seq' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('Database upgrade blocked by another open tab'));
    });
    const tx = this.db.transaction('audit');
    const cursor = await req(tx.objectStore('audit').openCursor(null, 'prev'));
    this.chainTail = cursor ? cursor.value : null;
    return this;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(store, id) { for (const fn of this.listeners) fn(store, id); }

  setUser(user) { this.user = user; }

  async all(store) { return req(this.db.transaction(store).objectStore(store).getAll()); }
  async get(store, id) { return id == null ? null : req(this.db.transaction(store).objectStore(store).get(id)); }
  async by(store, index, value) { return req(this.db.transaction(store).objectStore(store).index(index).getAll(value)); }
  async kvGet(key) { return req(this.db.transaction('kv').objectStore('kv').get(key)); }
  async kvSet(key, value) { const tx = this.db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(value, key); await done(tx); }
  async getBlob(id) { return req(this.db.transaction('blobs').objectStore('blobs').get(id)); }

  /** Serialise writes so audit seq/prev-hash stay consistent. */
  _serial(fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p; }

  /**
   * Write entities + blobs atomically with one audit entry.
   * ops: [{store, value} | {store, delete:id} | {blob:id, bytes} | {deleteBlob:id}]
   */
  write(ops, { action, entity, details = {}, permission = null, actor = null }) {
    return this._serial(async () => {
      const user = actor || this.user;
      if (permission) assertCan(user, permission);
      const entry = await appendAudit(this.chainTail ? [this.chainTail] : [], { actor: user?.id || 'system', role: user?.role || 'system', action, entity, details });
      const stores = new Set(['audit']);
      for (const op of ops) stores.add(op.store || 'blobs');
      const tx = this.db.transaction([...stores], 'readwrite');
      for (const op of ops) {
        if (op.blob) tx.objectStore('blobs').put(op.bytes, op.blob);
        else if (op.deleteBlob) tx.objectStore('blobs').delete(op.deleteBlob);
        else if (op.delete) tx.objectStore(op.store).delete(op.delete);
        else tx.objectStore(op.store).put({ ...op.value, updatedAt: new Date().toISOString(), updatedBy: user?.id || 'system' });
      }
      tx.objectStore('audit').put(entry);
      await done(tx);
      this.chainTail = entry;
      for (const op of ops) if (op.store) this._emit(op.store, op.value?.id || op.delete);
      return entry;
    });
  }

  put(store, value, meta) { return this.write([{ store, value }], { entity: value.id, ...meta }); }

  async auditLog() { return this.all('audit'); }
  async verifyAudit() { return verifyAudit(await this.auditLog()); }

  // ---------- Backup / restore ----------
  async exportBackup({ passphrase = null } = {}) {
    const workspace = { schema: 'realitytwin.workspace/3', exportedAt: new Date().toISOString(), stores: {}, kv: {}, audit: await this.auditLog(), blobs: [] };
    for (const s of ENTITY_STORES) workspace.stores[s] = await this.all(s);
    const entries = [];
    const tx = this.db.transaction('blobs');
    const keys = await req(tx.objectStore('blobs').getAllKeys());
    for (const k of keys) {
      const raw = await this.getBlob(k);
      const bytes = raw instanceof Uint8Array ? raw : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw instanceof ArrayBuffer ? raw : await new Response(raw).arrayBuffer());
      const file = `blobs/${encodeURIComponent(k)}.bin`;
      workspace.blobs.push({ id: k, file, sha256: await sha256Hex(bytes), size: bytes.length });
      entries.push({ name: file, data: bytes });
    }
    entries.unshift({ name: 'workspace.json', data: JSON.stringify(workspace, (key, v) => (ArrayBuffer.isView(v) ? { __typed: v.constructor.name, data: Array.from(v) } : v)) });
    const zip = createZip(entries);
    return passphrase ? encryptBytes(passphrase, zip) : zip;
  }

  async restoreBackup(bytes, { passphrase = null } = {}) {
    assertCan(this.user, 'backup.restore');
    let data = bytes;
    if (isEncrypted(bytes)) { if (!passphrase) throw new Error('This backup is encrypted: enter its passphrase'); data = await decryptBytes(passphrase, bytes); }
    const files = new Map(readZip(data).map((e) => [e.name, e.data]));
    const ws = JSON.parse(new TextDecoder().decode(files.get('workspace.json')), (k, v) => (v && v.__typed ? new globalThis[v.__typed](v.data) : v));
    if (ws.schema !== 'realitytwin.workspace/3') throw new Error(`Unsupported backup schema ${ws.schema}`);
    for (const b of ws.blobs) {
      const f = files.get(b.file);
      if (!f || (await sha256Hex(f)) !== b.sha256) throw new Error(`Backup blob ${b.id} missing or corrupted`);
    }
    const v = await verifyAudit(ws.audit);
    const stores = [...ENTITY_STORES, 'blobs', 'audit'];
    const tx = this.db.transaction(stores, 'readwrite');
    for (const s of stores) tx.objectStore(s).clear();
    for (const s of ENTITY_STORES) for (const obj of ws.stores[s] || []) tx.objectStore(s).put(obj);
    for (const b of ws.blobs) tx.objectStore('blobs').put(files.get(b.file), b.id);
    for (const e of ws.audit) tx.objectStore('audit').put(e);
    await done(tx);
    this.chainTail = ws.audit[ws.audit.length - 1] || null;
    await this.write([], { action: 'backup.restore', entity: 'workspace', details: { exportedAt: ws.exportedAt, auditIntact: v.ok } });
    this._emit('*');
    return { auditIntact: v.ok, counts: Object.fromEntries(ENTITY_STORES.map((s) => [s, (ws.stores[s] || []).length])) };
  }

  // ---------- Migration from RealityTwin 2.0 ----------
  static async detectV2() {
    if (!indexedDB.databases) return null;
    const dbs = await indexedDB.databases();
    return dbs.some((d) => d.name === 'RealityTwinAI_2_0') ? 'RealityTwinAI_2_0' : null;
  }

  /** Non-destructive: reads 2.0 data and creates a 'Migrated from 2.0' project. The 2.0 DB is left untouched. */
  async migrateV2() {
    assertCan(this.user, 'hierarchy.edit');
    const old = await new Promise((resolve, reject) => { const r = indexedDB.open('RealityTwinAI_2_0', 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); r.onupgradeneeded = () => { r.transaction.abort(); reject(new Error('2.0 database not present')); }; });
    const tx = old.transaction('records');
    const store = tx.objectStore('records');
    const state = (await req(store.get('state')))?.value;
    if (!state) throw new Error('No 2.0 workspace found');
    const blobFor = async (id) => (await req(old.transaction('records').objectStore('records').get('blob:' + id)))?.value;
    const project = { id: uid('prj'), name: 'Migrated from RealityTwin 2.0', code: 'RT2', description: state.settings?.org || '', migratedAt: new Date().toISOString() };
    const facility = { id: uid('fac'), projectId: project.id, name: state.settings?.org || 'Facility', location: '' };
    const ops = [{ store: 'projects', value: project }, { store: 'facilities', value: facility }];
    const areaIds = new Map();
    const areaFor = (name) => {
      const n = name || 'Unassigned area';
      if (!areaIds.has(n)) { const a = { id: uid('area'), facilityId: facility.id, name: n }; areaIds.set(n, a.id); ops.push({ store: 'areas', value: a }); }
      return areaIds.get(n);
    };
    const catMap = { pump: 'pump', vessel: 'vessel', tank: 'tank', separator: 'separator', pipeline: 'pipe', valve: 'valve' };
    const assetByTag = new Map();
    for (const a of state.assets || []) {
      const asset = { id: uid('ast'), areaId: areaFor(a.area), tag: a.id, name: a.name, type: catMap[(a.category || '').toLowerCase()] || 'unknown', typeSource: 'imported-2.0', status: a.status || 'Registered', migrated: true };
      assetByTag.set(a.id, asset.id);
      ops.push({ store: 'assets', value: asset });
    }
    // 2.0 never linked files or QA records to assets. Rather than guess a link, they are
    // placed on a clearly labelled holder entry from which the user moves them to real assets.
    let holder = null;
    const holderId = () => {
      if (!holder) { holder = { id: uid('ast'), areaId: areaFor('Unlinked 2.0 evidence'), tag: 'RT2-UNLINKED', name: 'Unlinked evidence from RealityTwin 2.0 — move to the correct asset', type: 'unknown', typeSource: null, container: true, migrated: true }; ops.push({ store: 'assets', value: holder }); }
      return holder.id;
    };
    let files = 0;
    for (const f of state.files || []) {
      const blob = await blobFor(f.id);
      if (!blob) continue;
      const bytes = new Uint8Array(await new Response(blob).arrayBuffer());
      const scan = { id: uid('scn'), assetId: holderId(), name: f.name, source: 'migrated-2.0', format: f.type, size: f.size, importedAt: f.date, sha256: await sha256Hex(bytes), units: 'unknown', unitsConfirmed: false, upAxis: 'y', blobId: 'blob_' + f.id };
      ops.push({ blob: scan.blobId, bytes }, { store: 'scans', value: scan });
      files++;
    }
    for (const s of state.sessions || []) {
      // 2.0 "sessions" were field-log records without geometry: preserved as notes on the asset.
      const id = assetByTag.get(s.asset);
      ops.push({ store: 'measurements', value: { id: uid('log'), kind: 'field-log', assetId: id || holderId(), scanId: null, label: s.name, notes: [s.type, s.location, s.notes].filter(Boolean).join(' · '), at: s.date, migrated: true } });
    }
    for (const q of state.qa || []) {
      ops.push({ store: 'inspections', value: { id: uid('ins'), assetId: holderId(), title: `2.0 QA record ${q.id}`, status: 'draft', createdBy: this.user?.id, createdAt: q.date, criteria: {}, observations: [{ id: uid('obs'), text: q.finding, severity: { Informational: 'info', Minor: 'minor', Major: 'major', Critical: 'critical' }[q.severity] || 'info', photos: [], at: q.date, by: '2.0' }], history: [], migrated: true, legacy: { baseline: q.baseline, followup: q.followup } } });
    }
    old.close();
    await this.write(ops, { action: 'migration.v2', entity: project.id, permission: 'hierarchy.edit', details: { assets: state.assets?.length || 0, sessions: state.sessions?.length || 0, files, qa: state.qa?.length || 0 } });
    await this.kvSet('migratedV2', new Date().toISOString());
    return { project, assets: state.assets?.length || 0, sessions: state.sessions?.length || 0, files, qa: state.qa?.length || 0 };
  }
}
