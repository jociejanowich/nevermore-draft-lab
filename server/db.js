// SQLite persistence using Node's built-in driver (Node 22.13+). No external deps.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dbPath = process.env.DB_PATH || join(root, 'data', 'nevermore.db');
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL COLLATE NOCASE,
    pass_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wishlist (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    prospect_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    tier TEXT NOT NULL DEFAULT 'Target',
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, prospect_id)
  );
  CREATE TABLE IF NOT EXISTS mocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS boards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS needs (
    pos TEXT PRIMARY KEY,
    priority INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    updated_by TEXT,
    updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY,
    json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

export function cacheGet(key) {
  const row = db.prepare('SELECT json, updated_at FROM cache WHERE key = ?').get(key);
  return row ? { value: JSON.parse(row.json), updatedAt: row.updated_at } : null;
}

export function cacheSet(key, value) {
  db.prepare(`INSERT INTO cache (key, json, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`)
    .run(key, JSON.stringify(value), Date.now());
}
