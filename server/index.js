// Nevermore Draft Lab — HTTP server (no framework). User data lives in Turso (or a local file).
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { q, initStore, storeKind } from './db.js';
import { state, bus, startSync, draftedMap } from './sync.js';
import { RAVENS_ID } from './espn.js';
import { DEFAULT_RAVENS_NEEDS, POSITIONS, blendNeeds, rosterNeeds } from './needs.js';
import { runMock } from './mock.js';
import { rerank } from './sources.js';

const PORT = Number(process.env.PORT || 4127);
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SESSION_DAYS = 30;

async function seedNeeds() {
  // One row per position. Clear any never-edited estimates from older versions so needs are
  // driven by real roster data until an admin sets a priority.
  await q.tx([
    ["UPDATE needs SET priority = 0, note = '' WHERE updated_by IS NULL"],
    ...DEFAULT_RAVENS_NEEDS.map((n) => ['INSERT OR IGNORE INTO needs (pos, priority, note) VALUES (?, ?, ?)', n.pos, n.priority, n.note]),
  ]);
}

// ----------------------------------------------------------------- helpers
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function send(res, status, body, headers = {}) {
  const json = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(json);
}

async function readBody(req) {
  if (!/application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON body required');
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 1e6) throw new HttpError(413, 'Body too large'); chunks.push(c); }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
}

const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));

function hashPassword(pw, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(pw, salt, 64).toString('hex') };
}

async function currentUser(req) {
  const token = cookies(req).nv_session;
  if (!token) return null;
  const row = await q.get(`SELECT u.id, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
                           WHERE s.token = ? AND s.expires_at > ?`, token, Date.now());
  return row ? { id: row.id, username: row.username, isAdmin: !!row.is_admin } : null;
}

async function requireUser(req) {
  const u = await currentUser(req);
  if (!u) throw new HttpError(401, 'Sign in required');
  return u;
}

// Behind a hosting provider's HTTPS proxy, mark cookies Secure.
const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https' || process.env.COOKIE_SECURE === '1';
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();

// Simple brute-force guard for sign-in/sign-up: 10 tries per IP per 15 minutes.
const attempts = new Map();
function rateLimit(req) {
  const ip = clientIp(req); const now = Date.now();
  const a = (attempts.get(ip) || []).filter((t) => now - t < 15 * 60_000);
  if (a.length >= 10) throw new HttpError(429, 'Too many attempts — wait a few minutes and try again');
  a.push(now); attempts.set(ip, a);
}
setInterval(() => { const now = Date.now(); for (const [ip, a] of attempts) if (!a.some((t) => now - t < 15 * 60_000)) attempts.delete(ip); }, 60_000).unref();

async function startSession(req, userId) {
  const token = randomBytes(32).toString('hex');
  await q.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, userId, Date.now() + SESSION_DAYS * 864e5);
  return `nv_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`;
}

const curatedNeeds = () => q.all('SELECT pos, priority, note, updated_by AS updatedBy, updated_at AS updatedAt FROM needs ORDER BY priority DESC, pos');

async function allTeamNeeds() {
  const out = {};
  for (const t of state.draft?.teams || []) out[t.id] = Object.fromEntries(POSITIONS.map((p) => [p, state.teamNeeds[t.id]?.[p]?.score ?? 0.3]));
  out[RAVENS_ID] = blendNeeds(await curatedNeeds(), state.teamNeeds[RAVENS_ID]);
  return out;
}

const wishlistFor = (userId) => q.all('SELECT prospect_id AS id, tier, notes FROM wishlist WHERE user_id = ? ORDER BY position', userId);

// ----------------------------------------------------------------- routes
const routes = {
  'GET /api/state': () => ({
    season: state.season,
    draft: state.draft && { name: state.draft.name, status: state.draft.status, rounds: state.draft.rounds, teams: state.draft.teams },
    order: state.order, orderSource: state.orderSource,
    projection: state.projection, boardSource: state.boardSource, rankSources: state.rankSources,
    ravensSchedule: state.schedules[RAVENS_ID] || [],
    ravensId: RAVENS_ID, sync: state.sync, errors: state.errors,
    prospectCount: state.prospects.length,
  }),

  'GET /api/prospects': () => {
    const drafted = draftedMap();
    return state.prospects.map((p) => ({ ...p, drafted: drafted[p.id] || null }));
  },

  'GET /api/news': () => state.news,

  'GET /api/needs': async () => {
    const curated = await curatedNeeds();
    return { curated, roster: state.teamNeeds[RAVENS_ID] || rosterNeeds({}),
      blended: blendNeeds(curated, state.teamNeeds[RAVENS_ID]), rosterSynced: state.sync.rosters || null };
  },

  'PUT /api/needs': async (req) => {
    const u = await requireUser(req);
    if (!u.isAdmin) throw new HttpError(403, 'Only admins can edit the Ravens needs board');
    const body = await readBody(req);
    await q.tx((body.needs || []).filter((n) => POSITIONS.includes(n.pos)).map((n) => [
      `UPDATE needs SET priority = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE pos = ?`,
      Math.max(0, Math.min(5, Math.round(Number(n.priority) || 0))), String(n.note || '').slice(0, 400), u.username, n.pos]));
    bus.emit('update', { type: 'needs' });
    return { ok: true, curated: await curatedNeeds() };
  },

  // -------- auth
  'GET /api/auth/me': async (req) => ({ user: await currentUser(req) }),

  'POST /api/auth/register': async (req, res) => {
    rateLimit(req);
    const { username, password } = await readBody(req);
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username || '')) throw new HttpError(400, 'Username: 3-24 letters, numbers or _');
    if (String(password || '').length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    if (await q.get('SELECT 1 AS x FROM users WHERE username = ?', username)) throw new HttpError(409, 'That username is taken');
    const isFirst = !(await q.get('SELECT COUNT(*) AS n FROM users')).n;
    const { salt, hash } = hashPassword(password);
    const { lastInsertRowid } = await q.run('INSERT INTO users (username, pass_hash, salt, is_admin) VALUES (?, ?, ?, ?)', username, hash, salt, isFirst ? 1 : 0);
    res.setHeader('set-cookie', await startSession(req, lastInsertRowid));
    return { user: { id: lastInsertRowid, username, isAdmin: isFirst } };
  },

  'POST /api/auth/login': async (req, res) => {
    rateLimit(req);
    const { username, password } = await readBody(req);
    const row = await q.get('SELECT * FROM users WHERE username = ?', String(username || ''));
    const ok = row && timingSafeEqual(Buffer.from(hashPassword(String(password || ''), row.salt).hash, 'hex'), Buffer.from(row.pass_hash, 'hex'));
    if (!ok) throw new HttpError(401, 'Wrong username or password');
    res.setHeader('set-cookie', await startSession(req, row.id));
    return { user: { id: row.id, username: row.username, isAdmin: !!row.is_admin } };
  },

  'POST /api/auth/logout': async (req, res) => {
    const token = cookies(req).nv_session;
    if (token) await q.run('DELETE FROM sessions WHERE token = ?', token);
    res.setHeader('set-cookie', 'nv_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return { ok: true };
  },

  // -------- per-user wishlist
  'GET /api/wishlist': async (req) => wishlistFor((await requireUser(req)).id),

  'PUT /api/wishlist': async (req) => {
    const u = await requireUser(req);
    const { items } = await readBody(req);
    if (!Array.isArray(items) || items.length > 300) throw new HttpError(400, 'items must be an array (max 300)');
    const TIERS = ['Must Have', 'Target', 'Value', 'Sleeper'];
    await q.tx([
      ['DELETE FROM wishlist WHERE user_id = ?', u.id],
      ...items.map((it, i) => ['INSERT OR IGNORE INTO wishlist (user_id, prospect_id, position, tier, notes) VALUES (?, ?, ?, ?, ?)',
        u.id, String(it.id), i, TIERS.includes(it.tier) ? it.tier : 'Target', String(it.notes || '').slice(0, 500)]),
    ]);
    return wishlistFor(u.id);
  },

  // -------- mock drafts
  'POST /api/mock/run': async (req) => {
    const user = await currentUser(req);
    const b = await readBody(req);
    if (!state.prospects.length) throw new HttpError(503, 'Prospect data still loading — try again in a moment');
    const excluded = Object.keys(draftedMap());
    // Rank the pool by the source the user picked (or their own custom board).
    let source = String(b.rankSource || 'drafttek');
    let customIds = [];
    if (source.startsWith('board:')) {
      const row = user && await q.get('SELECT items FROM boards WHERE id = ? AND user_id = ?', Number(source.slice(6)), user.id);
      if (!row) throw new HttpError(400, 'That custom ranking was not found');
      customIds = JSON.parse(row.items);
      source = 'custom';
    }
    return runMock({
      order: state.order, prospects: rerank(state.prospects, source, customIds), teamNeeds: await allTeamNeeds(),
      rounds: Math.max(1, Math.min(7, Number(b.rounds) || 1)),
      randomness: Number(b.randomness ?? 0.35),
      seed: Number(b.seed) || Math.floor(Math.random() * 2 ** 31),
      ravensMode: ['auto', 'wishlist', 'user'].includes(b.ravensMode) ? b.ravensMode : 'auto',
      wishlist: user ? (await wishlistFor(user.id)).map((w) => w.id) : [],
      userPicks: b.userPicks || {}, excluded,
    });
  },

  'GET /api/mocks': async (req) => (await q.all('SELECT id, name, data, created_at AS createdAt FROM mocks WHERE user_id = ? ORDER BY id DESC',
    (await requireUser(req)).id)).map((m) => ({ ...m, data: JSON.parse(m.data) })),

  'POST /api/mocks': async (req) => {
    const u = await requireUser(req);
    const { name, data } = await readBody(req);
    const json = JSON.stringify(data || {});
    if (json.length > 500_000) throw new HttpError(413, 'Mock too large');
    const { lastInsertRowid } = await q.run('INSERT INTO mocks (user_id, name, data) VALUES (?, ?, ?)', u.id, String(name || 'Untitled mock').slice(0, 80), json);
    return { id: lastInsertRowid };
  },
};

const boardRow = (r) => ({ id: r.id, name: r.name, items: JSON.parse(r.items), updatedAt: r.updated_at });
function cleanBoard(body) {
  const name = String(body.name || '').trim().slice(0, 60) || 'My rankings';
  const items = [...new Set((Array.isArray(body.items) ? body.items : []).map(String))].slice(0, 700);
  return { name, items: JSON.stringify(items) };
}

function matchRoute(method, path) {
  if (routes[`${method} ${path}`]) return { fn: routes[`${method} ${path}`] };
  if (path === '/api/boards' && method === 'GET') return { fn: async (req) =>
    (await q.all('SELECT * FROM boards WHERE user_id = ? ORDER BY id', (await requireUser(req)).id)).map(boardRow) };
  if (path === '/api/boards' && method === 'POST') return { fn: async (req) => {
    const u = await requireUser(req);
    if ((await q.get('SELECT COUNT(*) AS n FROM boards WHERE user_id = ?', u.id)).n >= 20) throw new HttpError(400, 'Limit of 20 rankings per account');
    const { name, items } = cleanBoard(await readBody(req));
    const { lastInsertRowid } = await q.run('INSERT INTO boards (user_id, name, items) VALUES (?, ?, ?)', u.id, name, items);
    return boardRow(await q.get('SELECT * FROM boards WHERE id = ?', lastInsertRowid));
  } };
  const bm = path.match(/^\/api\/boards\/(\d+)$/);
  if (bm && method === 'PUT') return { fn: async (req) => {
    const u = await requireUser(req);
    const { name, items } = cleanBoard(await readBody(req));
    const r = await q.run(`UPDATE boards SET name = ?, items = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`, name, items, Number(bm[1]), u.id);
    if (!r.changes) throw new HttpError(404, 'Ranking not found');
    return boardRow(await q.get('SELECT * FROM boards WHERE id = ?', Number(bm[1])));
  } };
  if (bm && method === 'DELETE') return { fn: async (req) => {
    await q.run('DELETE FROM boards WHERE id = ? AND user_id = ?', Number(bm[1]), (await requireUser(req)).id);
    return { ok: true };
  } };
  const m = path.match(/^\/api\/mocks\/(\d+)$/);
  if (m && method === 'DELETE') return { fn: async (req) => {
    await q.run('DELETE FROM mocks WHERE id = ? AND user_id = ?', Number(m[1]), (await requireUser(req)).id);
    return { ok: true };
  } };
  return null;
}

// ----------------------------------------------------------------- SSE
const clients = new Set();
bus.on('update', (evt) => {
  const msg = `event: update\ndata: ${JSON.stringify(evt)}\n\n`;
  for (const res of clients) res.write(msg);
});
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25_000).unref();

function sse(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
  res.write(`event: hello\ndata: ${JSON.stringify({ at: Date.now() })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
}

// ----------------------------------------------------------------- static
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

async function serveStatic(path, res) {
  const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
  let file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  try { if (!(await stat(file)).isFile()) throw 0; } catch { file = join(PUBLIC, 'index.html'); }
  const buf = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(buf);
}

// ----------------------------------------------------------------- server
await initStore();
await seedNeeds();

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (pathname === '/healthz') return send(res, 200, { ok: true });
    if (pathname === '/api/events') return sse(req, res);
    if (pathname.startsWith('/api/')) {
      const r = matchRoute(req.method, pathname);
      if (!r) throw new HttpError(404, 'Not found');
      return send(res, 200, await r.fn(req, res));
    }
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    return await serveStatic(pathname, res);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
  }
}).listen(PORT, () => console.log(`\n  🐦‍⬛  Nevermore Draft Lab → http://localhost:${PORT}  (saving user data to: ${storeKind})\n`));

startSync();
