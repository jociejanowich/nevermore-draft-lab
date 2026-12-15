// Team-need modelling: a curated Ravens priority list (editable by admins) blended with
// an automatic roster scan (depth + age + injuries) that refreshes from ESPN rosters.

export const POSITIONS = ['QB', 'RB', 'WR', 'TE', 'OT', 'IOL', 'EDGE', 'DT', 'LB', 'CB', 'S'];

/** Maps a draft-prospect position abbreviation to a need group. */
export function needGroup(pos) {
  const p = String(pos || '').toUpperCase();
  if (p === 'OG' || p === 'G' || p === 'C') return 'IOL';
  if (p === 'DE') return 'EDGE';
  if (p === 'NT') return 'DT';
  if (p === 'FB') return 'RB';
  if (p === 'FS' || p === 'SS') return 'S';
  if (p === 'T') return 'OT';
  return POSITIONS.includes(p) ? p : null;
}

// Starting-point Ravens board. Priorities are 1 (luxury) to 5 (critical); admins edit these in-app.
export const DEFAULT_RAVENS_NEEDS = [
  { pos: 'EDGE', priority: 5, note: 'Consistent pass rush off the edge is the top priority; the rotation leans on veterans.' },
  { pos: 'IOL', priority: 4, note: 'Interior protection in front of the QB; youth and depth wanted at guard/center.' },
  { pos: 'CB', priority: 4, note: 'Add a long, press-capable corner to pair with the young core.' },
  { pos: 'WR', priority: 4, note: 'Need a reliable outside separator to complement the existing receiving group.' },
  { pos: 'DT', priority: 3, note: 'Interior disruptor to keep the front physical and rotate fresh legs.' },
  { pos: 'OT', priority: 3, note: 'Swing tackle depth with starter upside.' },
  { pos: 'S', priority: 2, note: 'Third safety for sub-packages and special teams.' },
  { pos: 'LB', priority: 2, note: 'Off-ball LB depth behind the starters.' },
  { pos: 'TE', priority: 2, note: 'Developmental TE to continue the tight-end-heavy identity.' },
  { pos: 'RB', priority: 1, note: 'Late-round value only.' },
  { pos: 'QB', priority: 1, note: 'Developmental backup at most.' },
];

// Rough healthy-roster targets per group for a 53-man roster.
const IDEAL = { QB: 2, RB: 4, WR: 6, TE: 3, OT: 4, IOL: 5, EDGE: 5, DT: 5, LB: 5, CB: 6, S: 4 };

/** Returns { pos: { score 0..1, count, injured, avgAge, vets30, reason } } for every group. */
export function rosterNeeds(groups) {
  const out = {};
  // ESPN often files 3-4 OLB edge rushers under "LB"; judge EDGE + LB as one front-seven pool.
  const front = ['EDGE', 'LB'].reduce((s, k) => s + (groups[k]?.count || 0), 0);
  for (const pos of POSITIONS) {
    const g = groups[pos] || { count: 0, injured: 0, avgAge: null, vets30: 0 };
    const count = pos === 'EDGE' || pos === 'LB' ? front / 2 : g.count;
    const depth = Math.max(0, Math.min(1, (IDEAL[pos] - count) / IDEAL[pos] + 0.25));
    const age = g.avgAge ? Math.max(0, Math.min(1, (g.avgAge - 25.5) / 5)) : 0.3;
    const inj = Math.min(1, (g.injured || 0) / 3);
    const vets = g.count ? Math.min(1, (g.vets30 || 0) / g.count) : 0;
    const score = +(0.45 * depth + 0.25 * age + 0.15 * inj + 0.15 * vets).toFixed(3);
    const reasons = [];
    if (count < IDEAL[pos]) reasons.push(`thin depth (${Math.round(count * 10) / 10}/${IDEAL[pos]})`);
    if (g.avgAge && g.avgAge >= 28) reasons.push(`aging group (avg ${g.avgAge})`);
    if (g.injured) reasons.push(`${g.injured} on IR/out`);
    if (g.vets30) reasons.push(`${g.vets30} player${g.vets30 > 1 ? 's' : ''} 30+`);
    out[pos] = { score, count: g.count, injured: g.injured || 0, avgAge: g.avgAge, vets30: g.vets30 || 0,
      players: g.players || [], reason: reasons.join(', ') || 'stable' };
  }
  return out;
}

/** Blend curated priorities (1-5) with roster scan into a 0..1 weight per position. */
export function blendNeeds(curated, roster) {
  const out = {};
  for (const pos of POSITIONS) {
    const c = curated?.find((n) => n.pos === pos);
    const r = roster?.[pos]?.score ?? 0.3;
    out[pos] = c ? +(0.65 * (c.priority / 5) + 0.35 * r).toFixed(3) : +r.toFixed(3);
  }
  return out;
}
