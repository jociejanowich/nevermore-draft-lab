// "If the season ended today" draft order, following the NFL's draft-order rules as closely as the
// public data allows:
//   1. Non-playoff teams pick 1-18, worst record first.
//   2. Playoff teams (seeds 1-7 in each conference today) pick 19-32. Their real order depends on
//      playoff results, so today they are ordered by record like everyone else.
//   3. Ties are broken by strength of schedule (combined win % of all 17 opponents): the team with
//      the EASIER schedule picks first. Any remaining tie falls back to a fixed coin flip.
//   4. Teams tied on record rotate their order in each later round (rounds 2-7).
// Compensatory picks, forfeitures and traded picks only exist once ESPN publishes the official order.

const pct = (t) => (t.wins + t.ties / 2) / Math.max(1, t.wins + t.losses + t.ties);

export function strengthOfSchedule(teamId, schedule, standings) {
  let w = 0; let g = 0;
  for (const game of schedule || []) {
    const o = standings[game.opponentId];
    if (!o) continue;
    w += o.wins + o.ties / 2;
    g += o.wins + o.losses + o.ties;
  }
  return g ? w / g : 0.5;
}

/** Stable pseudo coin flip so the order doesn't jitter between syncs. */
const coin = (id) => ((Number(id) * 2654435761) >>> 0) % 1000;

export function projectOrder(standings, schedules, rounds = 7) {
  const teams = Object.values(standings).map((t) => ({
    ...t, pct: pct(t), sos: strengthOfSchedule(t.id, schedules[t.id], standings), playoff: t.playoffSeed <= 7,
  }));
  const cmp = (a, b) => a.pct - b.pct || a.sos - b.sos || coin(a.id) - coin(b.id);
  const ordered = [...teams.filter((t) => !t.playoff).sort(cmp), ...teams.filter((t) => t.playoff).sort(cmp)];

  // Tie groups (same bucket + same win %) for round-by-round rotation and for explaining the order.
  const groups = [];
  for (const t of ordered) {
    const last = groups.at(-1);
    if (last && last[0].playoff === t.playoff && Math.abs(last[0].pct - t.pct) < 1e-9) last.push(t); else groups.push([t]);
  }

  const meta = {};
  let rank = 1;
  for (const g of groups) {
    for (const t of g) {
      meta[t.id] = { rank: rank++, record: `${t.wins}-${t.losses}${t.ties ? '-' + t.ties : ''}`, winPct: +t.pct.toFixed(3),
        sos: +t.sos.toFixed(3), playoff: t.playoff, seed: t.playoff ? t.playoffSeed : null, conference: t.conference,
        tiedWith: g.filter((x) => x.id !== t.id).map((x) => x.id) };
    }
  }

  const order = [];
  for (let r = 1; r <= rounds; r++) {
    let pick = 1;
    for (const g of groups) {
      const k = (r - 1) % g.length;
      for (const t of [...g.slice(k), ...g.slice(0, k)]) {
        order.push({ overall: order.length + 1, round: r, pick: pick++, teamId: t.id, status: 'PROJECTED',
          traded: false, tradeNote: '', athlete: null });
      }
    }
  }
  return { order, meta };
}
