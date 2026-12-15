// Background sync: polls ESPN on a schedule, keeps an in-memory snapshot (also persisted to
// SQLite so the app starts instantly / offline), and emits events that are pushed to browsers.
import { EventEmitter } from 'node:events';
import { cacheGet, cacheSet } from './db.js';
import { fetchDraft, fetchProspects, fetchNews, fetchRoster, fetchStandings, fetchSchedule, draftYearFor, RAVENS_ID } from './espn.js';
import { fetchBigBoard, mergeBoards } from './bigboard.js';
import { projectOrder } from './order.js';
import { SOURCES, fetchCbsBoard, fetchOurladsBoard, attachSource } from './sources.js';
import { rosterNeeds } from './needs.js';

export const bus = new EventEmitter();
bus.setMaxListeners(0);

// Always the upcoming real draft class (e.g. Dec 2026 -> 2027 draft). No replays or overrides.
const SEASON = draftYearFor();

const MIN = 60_000;
const INTERVAL = {
  draftLive: 15_000, draftIdle: 10 * MIN, news: 5 * MIN, prospects: 6 * 60 * MIN, rosters: 12 * 60 * MIN,
  standings: 10 * MIN, schedules: 6 * 60 * MIN,
};

export const state = {
  season: SEASON,
  draft: null,            // normalized ESPN draft (status, teams, picks)
  order: [],              // every pick slot (official, or projected from records)
  orderSource: 'pending', // official | projected
  projection: {},         // teamId -> { rank, record, winPct, sos, playoff, seed, tiedWith }
  standings: {},          // teamId -> current NFL record + playoff seed
  schedules: {},          // teamId -> regular-season games
  boardSource: '',        // where the prospect rankings come from
  rankSources: {},        // sourceId -> { label, url, count } for sources that loaded
  prospects: [],
  news: [],
  rosters: {},            // teamId -> roster groups
  teamNeeds: {},          // teamId -> rosterNeeds()
  sync: {},               // source -> ISO time of last good sync
  errors: {},             // source -> last error message
};

const key = (k) => `${k}:${SEASON}`;

function load() {
  for (const k of ['draft', 'prospects', 'news', 'rosters', 'sync', 'standings', 'schedules', 'boardSource', 'rankSources']) {
    const c = cacheGet(key(k));
    if (c) state[k] = c.value;
  }
  for (const [id, groups] of Object.entries(state.rosters)) state.teamNeeds[id] = rosterNeeds(groups);
  if (state.draft) buildOrder();
}

function mark(source, err) {
  if (err) { state.errors[source] = String(err.message || err); console.warn(`[sync] ${source}: ${state.errors[source]}`); return; }
  delete state.errors[source];
  state.sync[source] = new Date().toISOString();
  cacheSet(key('sync'), state.sync);
}

/**
 * Official picks once ESPN publishes them (includes trades/comp picks). Until then: the order if the
 * season ended today, from live standings + strength-of-schedule tiebreaks (see order.js).
 */
export function buildOrder() {
  const d = state.draft;
  const rounds = d?.rounds || 7;
  const hasStandings = Object.keys(state.standings).length >= 32;
  const projected = hasStandings ? projectOrder(state.standings, state.schedules, rounds) : null;
  if (projected) state.projection = projected.meta;
  const official = (d?.picks || []).filter((p) => p.teamId && p.teamId !== 'undefined');
  const officialRounds = new Set(official.map((p) => p.round));
  if (official.length && (officialRounds.size >= rounds || !projected || ['in', 'post'].includes(d.status?.state))) {
    // The NFL's order is out (or the draft is underway): use it exactly, trades and comp picks included.
    state.order = official;
    state.orderSource = 'official';
  } else if (official.length) {
    // Only some rounds published so far: official where it exists, projection for the rest.
    let overall = Math.max(...official.map((p) => p.overall));
    const rest = projected.order.filter((p) => !officialRounds.has(p.round)).map((p) => ({ ...p, overall: ++overall }));
    state.order = [...official, ...rest].sort((a, b) => a.round - b.round || a.overall - b.overall);
    state.orderSource = 'mixed';
  } else if (projected) {
    state.order = projected.order;
    state.orderSource = 'projected';
  }
}

function applyDraft(next) {
  const prevMade = new Set((state.draft?.picks || []).filter((p) => p.athlete).map((p) => p.overall));
  const prevSig = JSON.stringify([state.draft?.status, state.draft?.teams?.map((t) => t.record), state.draft?.picks?.map((p) => [p.teamId, p.athlete?.id, p.status])]);
  state.draft = next;
  buildOrder();
  cacheSet(key('draft'), next);
  const newPicks = next.picks.filter((p) => p.athlete && !prevMade.has(p.overall));
  const sig = JSON.stringify([next.status, next.teams.map((t) => t.record), next.picks.map((p) => [p.teamId, p.athlete?.id, p.status])]);
  if (sig !== prevSig) bus.emit('update', { type: 'draft' });
  // Only announce picks during a live draft (not on first load of a finished one).
  if (prevMade.size || next.status.state === 'in') for (const p of newPicks) bus.emit('update', { type: 'pick', pick: p });
}

/**
 * Guard against anything that isn't the real, in-progress (or finished) draft for this class:
 * before ESPN marks the draft live, no slot may carry a selection.
 */
function sanitizeDraft(d) {
  if (Number(d.season) !== SEASON) throw new Error(`ESPN returned the ${d.season} draft, expected ${SEASON}`);
  if (d.status.state === 'in' || d.status.state === 'post') return d;
  return { ...d, picks: d.picks.map((p) => ({ ...p, athlete: null, status: 'PENDING' })) };
}

// ---------------------------------------------------------------- pollers
async function syncDraft() {
  try {
    applyDraft(sanitizeDraft(await fetchDraft(SEASON)));
    mark('draft');
  } catch (e) { mark('draft', e); }
  const live = state.draft?.status?.state === 'in';
  // Poll every 15s on draft days; every minute in draft month so the start is caught quickly.
  const draftMonth = new Date().getFullYear() === SEASON && [3, 4].includes(new Date().getMonth());
  setTimeout(syncDraft, live ? INTERVAL.draftLive : draftMonth ? MIN : INTERVAL.draftIdle);
}

async function syncStandings() {
  try {
    const next = await fetchStandings();
    const changed = JSON.stringify(next) !== JSON.stringify(state.standings);
    state.standings = next;
    cacheSet(key('standings'), next);
    if (changed) { buildOrder(); bus.emit('update', { type: 'draft' }); }
    mark('standings');
  } catch (e) { mark('standings', e); }
  setTimeout(syncStandings, INTERVAL.standings);
}

/** All 32 schedules (for strength of schedule and the Ravens' remaining games). */
async function syncSchedules() {
  try {
    const ids = Object.keys(state.standings).length ? Object.keys(state.standings) : (state.draft?.teams || []).map((t) => t.id);
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < ids.length) {
        const id = ids[i++];
        try { state.schedules[id] = await fetchSchedule(id, SEASON - 1); } catch (e) { console.warn(`[sync] schedule ${id}: ${e.message}`); }
      }
    }));
    cacheSet(key('schedules'), state.schedules);
    buildOrder();
    bus.emit('update', { type: 'draft' });
    mark('schedules');
  } catch (e) { mark('schedules', e); }
  // Results change weekly; refresh more often during game windows is unnecessary since standings drive records.
  setTimeout(syncSchedules, INTERVAL.schedules);
}

async function syncNews() {
  try {
    const news = await fetchNews();
    const old = new Set(state.news.map((n) => n.id));
    const fresh = news.filter((n) => !old.has(n.id));
    state.news = news.slice(0, 80);
    cacheSet(key('news'), state.news);
    if (fresh.length) bus.emit('update', { type: 'news', count: fresh.length, headline: fresh[0].headline });
    mark('news');
  } catch (e) { mark('news', e); }
  setTimeout(syncNews, INTERVAL.news);
}

async function syncProspects() {
  try {
    const [espn, board, cbs, ourlads] = await Promise.allSettled([fetchProspects(SEASON), fetchBigBoard(SEASON), fetchCbsBoard(SEASON), fetchOurladsBoard(SEASON)]);
    for (const [n, r] of [['ESPN', espn], ['DraftTek', board], ['CBS', cbs], ['Ourlads', ourlads]]) if (r.status === 'rejected') console.warn(`[sync] ${n} rankings: ${r.reason?.message}`);
    const list = mergeBoards(espn.value || [], board.value || []);
    if (cbs.value?.length) attachSource(list, 'cbs', cbs.value);
    if (ourlads.value?.length) attachSource(list, 'ourlads', ourlads.value);
    const counts = { drafttek: board.value?.length || 0, cbs: cbs.value?.length || 0, espn: espn.value?.length || 0, ourlads: ourlads.value?.length || 0 };
    const rankSources = Object.fromEntries(Object.entries(counts).filter(([, n]) => n).map(([id, count]) => [id, { ...SOURCES[id], count }]));
    if (list.length) {
      state.rankSources = rankSources;
      cacheSet(key('rankSources'), rankSources);
      state.prospects = list;
      state.boardSource = board.value?.length ? `DraftTek ${SEASON} big board (${board.value.length}) + ESPN grades/reports` : 'ESPN';
      cacheSet(key('prospects'), list);
      cacheSet(key('boardSource'), state.boardSource);
      bus.emit('update', { type: 'prospects' });
    }
    mark('prospects');
  } catch (e) { mark('prospects', e); }
  setTimeout(syncProspects, INTERVAL.prospects);
}

async function syncRosters() {
  try {
    const teamIds = (state.draft?.teams || []).map((t) => t.id);
    if (!teamIds.includes(RAVENS_ID)) teamIds.unshift(RAVENS_ID);
    // Ravens first so the Needs view fills quickly, then the league, 4 at a time.
    const queue = [RAVENS_ID, ...teamIds.filter((id) => id !== RAVENS_ID)];
    let i = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < queue.length) {
        const id = queue[i++];
        try {
          state.rosters[id] = await fetchRoster(id);
          state.teamNeeds[id] = rosterNeeds(state.rosters[id]);
        } catch (e) { console.warn(`[sync] roster ${id}: ${e.message}`); }
      }
    }));
    cacheSet(key('rosters'), state.rosters);
    bus.emit('update', { type: 'needs' });
    mark('rosters');
  } catch (e) { mark('rosters', e); }
  setTimeout(syncRosters, INTERVAL.rosters);
}

export async function startSync() {
  load();
  console.log(`[sync] tracking the ${SEASON} NFL draft class`);
  await syncDraft();          // rosters need team ids from the draft feed
  await syncStandings();
  syncSchedules();
  syncNews();
  syncProspects();
  syncRosters();
}

/** Map of prospect id -> pick that selected them. */
export function draftedMap() {
  const m = {};
  const s = state.draft?.status?.state;
  if (s !== 'in' && s !== 'post') return m; // nobody is drafted until the real draft starts
  for (const p of state.order) if (p.athlete) m[p.athlete.id] = { overall: p.overall, round: p.round, pick: p.pick, teamId: p.teamId };
  return m;
}
