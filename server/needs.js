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

// Admin overrides start empty: until an admin sets a priority, needs come purely from the
// live ESPN roster scan below (real players, ages, injuries). Priority 0 = "auto".
export const DEFAULT_RAVENS_NEEDS = POSITIONS.map((pos) => ({ pos, priority: 0, note: '' }));

// Rough healthy-roster targets per group for a 53-man roster.
const IDEAL = { QB: 2, RB: 4, WR: 6, TE: 3, OT: 4, IOL: 5, EDGE: 5, DT: 5, LB: 5, CB: 6, S: 4 };

/** Returns { pos: { score 0..1, count, injured, avgAge, vets30, reason } } for every group. */
export function rosterNeeds(groups) {
  const out = {};
  // ESPN files most 3-4 OLB edge rushers under "LB", so EDGE and LB are judged as one front-seven
  // pool (split evenly) rather than trusting the label.
  const merge = (keys) => {
    const gs = keys.map((k) => groups[k]).filter(Boolean);
    const players = gs.flatMap((g) => g.players || []);
    const ages = players.filter((p) => !p.injured && p.age).map((p) => p.age);
    return { count: gs.reduce((s, g) => s + g.count, 0) / keys.length, injured: gs.reduce((s, g) => s + g.injured, 0) / keys.length,
      vets30: gs.reduce((s, g) => s + g.vets30, 0) / keys.length, players, activeTotal: gs.reduce((s, g) => s + g.count, 0),
      injuredTotal: gs.reduce((s, g) => s + g.injured, 0), vetsTotal: gs.reduce((s, g) => s + g.vets30, 0),
      avgAge: ages.length ? +(ages.reduce((s, x) => s + x, 0) / ages.length).toFixed(1) : null };
  };
  const front = merge(['EDGE', 'LB']);
  for (const pos of POSITIONS) {
    const g = pos === 'EDGE' || pos === 'LB' ? front : groups[pos] || { count: 0, injured: 0, avgAge: null, vets30: 0, players: [] };
    // Injured/out players still belong to the team (most return), so they count half toward depth.
    const bodies = g.count + 0.5 * (g.injured || 0);
    const depth = Math.max(0, Math.min(1, (IDEAL[pos] - bodies) / IDEAL[pos] + 0.25));
    const age = g.avgAge ? Math.max(0, Math.min(1, (g.avgAge - 25.5) / 5)) : 0.3;
    const inj = Math.min(1, (g.injured || 0) / 3);
    const vets = g.count ? Math.min(1, (g.vets30 || 0) / g.count) : 0;
    const score = +(0.5 * depth + 0.3 * age + 0.05 * inj + 0.15 * vets).toFixed(3);
    // An established starter (31 or younger, 4+ seasons) on the roster — even if currently out —
    // means QB is not a real draft need regardless of depth/age math.
    const franchiseQB = pos === 'QB' && (g.players || []).filter((p) => p.age && p.age <= 31 && (p.exp ?? 0) >= 4)
      .sort((a, b) => (b.exp ?? 0) - (a.exp ?? 0))[0]; // most experienced qualifying QB is the starter

    const r1 = (x) => Math.round(x * 10) / 10;
    const reasons = [];
    if (g.count < IDEAL[pos]) reasons.push(`thin depth (${r1(g.count)}/${IDEAL[pos]})`);
    if (g.avgAge && g.avgAge >= 28) reasons.push(`aging group (avg ${g.avgAge})`);
    const injN = g.injuredTotal ?? g.injured, v30 = g.vetsTotal ?? g.vets30;
    if (injN) reasons.push(`${injN} on IR/out`);
    if (v30) reasons.push(`${v30} player${v30 > 1 ? 's' : ''} 30+`);
    if (franchiseQB) reasons.unshift(`established starter: ${franchiseQB.name}`);
    out[pos] = { score: franchiseQB ? Math.min(score, 0.12) : score, count: g.activeTotal ?? g.count, injured: r1(g.injured || 0), avgAge: g.avgAge, vets30: r1(g.vets30 || 0),
      players: [...(g.players || [])].sort((a, b) => (b.exp ?? 0) - (a.exp ?? 0)), reason: reasons.join(', ') || 'stable',
      pooled: pos === 'EDGE' || pos === 'LB' };
  }
  return out;
}

/** Roster scan is the base; an admin priority (1-5), when set, is blended in at 65%. */
export function blendNeeds(curated, roster) {
  const out = {};
  for (const pos of POSITIONS) {
    const c = curated?.find((n) => n.pos === pos && n.priority > 0);
    const r = roster?.[pos]?.score ?? 0.3;
    out[pos] = c ? +(0.65 * (c.priority / 5) + 0.35 * r).toFixed(3) : +r.toFixed(3);
  }
  return out;
}
