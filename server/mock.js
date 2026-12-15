// Mock draft engine. Deterministic for a given seed, so the "you pick for the Ravens" mode can
// pause at each Ravens slot, take the user's choice, and replay to the same point.
import { needGroup, POSITIONS } from './needs.js';
import { RAVENS_ID } from './espn.js';

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Premium positions go a bit earlier than their pure rank; RB/S/LB a bit later.
const POS_VALUE = { QB: 1.03, EDGE: 1.05, OT: 1.04, CB: 1.03, WR: 1.02, DT: 1.0, IOL: 0.97, TE: 0.96, S: 0.95, LB: 0.94, RB: 0.93 };

function baseValue(p, n) {
  const rank = p.overallRank ?? n + 50;
  const g = needGroup(p.pos);
  return (100 - rank * (60 / Math.max(n, 60))) * (POS_VALUE[g] ?? 0.85);
}

/**
 * @param {object} o
 *  order: pick slots [{overall, round, pick, teamId}]
 *  prospects: ranked prospects
 *  teamNeeds: teamId -> {pos: weight 0..1}
 *  rounds, randomness (0..1), seed
 *  ravensMode: 'auto' | 'wishlist' | 'user'
 *  wishlist: prospect ids in priority order
 *  userPicks: { [overall]: prospectId } (for 'user' mode)
 *  excluded: prospect ids already off the board (real picks)
 */
export function runMock(o) {
  const rand = rng(o.seed);
  const n = o.prospects.length;
  const maxRounds = Math.max(1, Math.min(o.rounds || 1, Math.floor(n / 32) || 1));
  const slots = o.order.filter((s) => s.round <= maxRounds);
  const excluded = new Set(o.excluded || []);
  const pool = o.prospects.filter((p) => !excluded.has(p.id)).map((p) => ({ ...p, value: baseValue(p, n) }));
  const needs = {};
  const getNeeds = (teamId) => (needs[teamId] ??= { ...(o.teamNeeds[teamId] || Object.fromEntries(POSITIONS.map((p) => [p, 0.3]))) });
  const wish = (o.wishlist || []).filter((id) => !excluded.has(id));
  const R = Math.max(0, Math.min(1, o.randomness ?? 0.35));
  const results = [];

  for (const slot of slots) {
    if (!pool.length) break;
    // Real picks already made stay as-is.
    if (slot.athlete) { results.push({ ...slot, prospect: slot.athlete, real: true }); continue; }
    const isRavens = slot.teamId === RAVENS_ID;
    const tn = getNeeds(slot.teamId);
    let choice = null;
    let why = '';

    if (isRavens && o.ravensMode === 'user') {
      const wanted = o.userPicks?.[slot.overall];
      choice = wanted && pool.find((p) => p.id === String(wanted));
      if (!choice) {
        // During a live draft the real board can move between re-sims and take the player chosen earlier.
        const missed = wanted ? o.prospects.find((p) => p.id === String(wanted))?.name || null : null;
        return { paused: true, at: slot, picks: results, maxRounds, missed,
          available: rankForTeam(pool, tn, slot.overall, 0, rand).slice(0, 40).map(slim) };
      }
      why = 'Your pick';
    }
    if (!choice && isRavens && o.ravensMode === 'wishlist') {
      const reachLimit = slot.overall + 18 + R * 15;
      const id = wish.find((w) => pool.some((p) => p.id === w && (p.overallRank ?? 999) <= reachLimit));
      if (id) { choice = pool.find((p) => p.id === id); why = 'Top available from your wishlist'; }
    }
    if (!choice) {
      const ranked = rankForTeam(pool, tn, slot.overall, R, rand);
      choice = ranked[0];
      const g = needGroup(choice.pos);
      why = (tn[g] ?? 0) >= 0.5 ? `Fills a top need (${g})` : (choice.overallRank ?? 999) <= slot.overall ? 'Best player available' : 'Scheme/need fit';
    }

    pool.splice(pool.indexOf(choice), 1);
    const g = needGroup(choice.pos);
    if (g && tn[g] !== undefined) tn[g] = +(tn[g] * 0.35).toFixed(3); // need is (mostly) met
    results.push({ ...slot, prospect: slim(choice), why, reach: (choice.overallRank ?? slot.overall) - slot.overall });
  }

  const ravens = results.filter((r) => r.teamId === RAVENS_ID);
  return { paused: false, picks: results, maxRounds, ravens, grade: gradeHaul(ravens) };
}

function rankForTeam(pool, tn, overall, R, rand) {
  return pool.map((p) => {
    const g = needGroup(p.pos);
    const need = tn[g] ?? 0.1;
    const rank = p.overallRank ?? overall + 60;
    const window = 12 + R * 20;
    const reachPenalty = rank > overall + window ? (rank - overall - window) * 0.9 : 0;
    const score = p.value * (1 + need * 0.3) - reachPenalty + (rand() - 0.5) * R * 18;
    return { p, score };
  }).sort((a, b) => b.score - a.score).map((x) => x.p);
}

const slim = (p) => ({ id: p.id, name: p.name, pos: p.pos, college: p.college, overallRank: p.overallRank,
  posRank: p.posRank, grade: p.grade, headshot: p.headshot });

function gradeHaul(picks) {
  if (!picks.length) return null;
  // Positive = value (player ranked higher than slot). Average across picks.
  const v = picks.reduce((s, r) => s + -(r.reach ?? 0) / Math.max(8, r.overall * 0.25), 0) / picks.length;
  const scale = [[1.2, 'A+'], [0.7, 'A'], [0.35, 'A-'], [0.1, 'B+'], [-0.15, 'B'], [-0.4, 'B-'], [-0.7, 'C+'], [-1, 'C']];
  return (scale.find(([t]) => v >= t) || [0, 'D'])[1];
}
