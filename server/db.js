// Persistence.
//
// * User data (accounts, sessions, targets, rankings, mocks, needs) goes through the libSQL client:
//   a Turso cloud database when TURSO_DATABASE_URL is set (free hosting where the server's disk is
//   wiped on every restart), otherwise a local SQLite file. Same SQL either way.
// * The ESPN/rankings cache is disposable and lives in a local SQLite file via Node's built-in
//   driver; on a fresh server it simply refills from the live feeds within a minute.
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.DB_PATH || join(root, 'data', 'nevermore.db');
const cachePath = process.env.CACHE_PATH || join(dirname(dbPath), 'cache.db');
mkdirSync(dirname(dbPath), { recursive: true });
mkdirSync(dirname(cachePath), { recursive: true });

// ---------------------------------------------------------------- user data
const remote = process.env.TURSO_DATABASE_URL;
export const storeKind = remote ? 'turso' : 'local file';
const client = createClient(remote
  ? { url: remote, authToken: process.env.TURSO_AUTH_TOKEN }
  : { url: `file:${dbPath}` });

const plain = (rs, row) => Object.fromEntries(rs.columns.map((c) => [c, row[c]]));
const stmt = (sql, args) => ({ sql, args: args.map((a) => (a === undefined ? null : a)) });

/** Async query helpers shared by every route. */
export const q = {
  async get(sql, ...args) { const rs = await client.execute(stmt(sql, args)); return rs.rows[0] ? plain(rs, rs.rows[0]) : undefined; },
  async all(sql, ...args) { const rs = await client.execute(stmt(sql, args)); return rs.rows.map((r) => plain(rs, r)); },
  async run(sql, ...args) {
    const rs = await client.execute(stmt(sql, args));
    return { changes: rs.rowsAffected, lastInsertRowid: rs.lastInsertRowid == null ? null : Number(rs.lastInsertRowid) };
  },
  /** Runs [sql, ...args] tuples as one all-or-nothing transaction. */
  async tx(statements) { await client.batch(statements.map(([sql, ...args]) => stmt(sql, args)), 'write'); },
};

export async function initStore() {
  await client.batch([
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL COLLATE NOCASE,
      pass_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS wishlist (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      prospect_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      tier TEXT NOT NULL DEFAULT 'Target',
      notes TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (user_id, prospect_id))`,
    `CREATE TABLE IF NOT EXISTS mocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      items TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS needs (
      pos TEXT PRIMARY KEY,
      priority INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      updated_by TEXT,
      updated_at TEXT)`,
    'CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)',
    'CREATE INDEX IF NOT EXISTS mocks_user ON mocks(user_id)',
    'CREATE INDEX IF NOT EXISTS boards_user ON boards(user_id)',
  ], 'write');
  // Expired sessions are dead weight; clear them on boot.
  await q.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
}

// ---------------------------------------------------------------- disposable feed cache
const cache = new DatabaseSync(cachePath);
cache.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
`);

export function cacheGet(key) {
  const row = cache.prepare('SELECT json, updated_at FROM cache WHERE key = ?').get(key);
  return row ? { value: JSON.parse(row.json), updatedAt: row.updated_at } : null;
}

export function cacheSet(key, value) {
  cache.prepare(`INSERT INTO cache (key, json, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), Date.now());
}
