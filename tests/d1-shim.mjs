// Minimal D1-compatible shim over node:sqlite so the real worker code runs in tests.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
export function makeDB() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE,phone TEXT UNIQUE,password_hash TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'student',is_active INTEGER NOT NULL DEFAULT 1,is_guest INTEGER NOT NULL DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
   CREATE TABLE admin_sessions (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,token_hash TEXT NOT NULL,expires_at TEXT NOT NULL);
   CREATE TABLE login_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT NOT NULL,created_at TEXT NOT NULL);`);
  for (const f of ["008_omr_system", "009_omr_options", "010_omr_symbols_attempts_portal", "011_omr_autodetect_live", "012_omr_shift_first"]) db.exec(fs.readFileSync(new URL(`../database/migrations/${f}.sql`, import.meta.url), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    _run() { const st = db.prepare(sql); const r = st.run(...args); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
    async run() { return this._run(); },
    async first() { return db.prepare(sql).get(...args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...args), success: true }; },
  });
  return {
    raw: db,
    prepare: (sql) => stmt(sql),
    async batch(list) { db.exec("BEGIN"); try { const out = list.map((s) => s._run()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } },
  };
}
export function makeR2() { const m = new Map(); return { m, async put(k, v, o) { m.set(k, { body: v, httpMetadata: o?.httpMetadata }); }, async get(k) { return m.get(k) || null; }, async delete(k) { m.delete(k); } }; }
