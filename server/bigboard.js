// Full-depth prospect board. ESPN only ranks ~100 players for the upcoming class, which isn't
// enough for a 7-round (224+ pick) draft, so the ranking spine comes from DraftTek's public
// big board (600+ ranked prospects with height/weight/class). ESPN data (grade, scouting
// report, headshot, ESPN id) is layered on wherever the same player appears in both.
const BASE = 'https://www.drafttek.com';

const POS_MAP = { WRS: 'WR', CBN: 'CB', DL1T: 'DT', DL3T: 'DT', DL5T: 'DT', OLB: 'EDGE', ILB: 'LB', OC: 'C', PK: 'K' };
const POS_NAME = { QB: 'Quarterback', RB: 'Running Back', WR: 'Wide Receiver', TE: 'Tight End', OT: 'Offensive Tackle',
  OG: 'Guard', C: 'Center', DT: 'Defensive Tackle', EDGE: 'Edge Rusher', LB: 'Linebacker', CB: 'Cornerback', S: 'Safety',
  K: 'Kicker', P: 'Punter', LS: 'Long Snapper' };

const decode = (s) => String(s || '').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();
export const normName = (n) => String(n || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');

async function getText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'NevermoreDraftLab/1.0 (+personal draft tracker)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

const pageUrl = (season, n) => `${BASE}/${season}-NFL-Draft-Big-Board/Top-NFL-Draft-Prospects-${season}-Page-${n}.asp`;

function parseHeight(s) {
  const m = String(s).match(/(\d)'\s*(\d{1,2})/);
  return m ? Number(m[1]) * 12 + Number(m[2]) : null;
}

export async function fetchBigBoard(season) {
  const first = await getText(pageUrl(season, 1));
  const json = first.match(/<script type="application\/json" id="bbPlayerSearchData">([\s\S]*?)<\/script>/);
  if (!json) throw new Error('DraftTek big board format changed (no player data block)');
  const data = JSON.parse(json[1]);
  const pages = Math.max(1, Math.ceil((data.players?.length || 0) / (data.pageSize || 150)));
  const html = [first];
  for (let n = 2; n <= pages; n++) {
    try { html.push(await getText(pageUrl(season, n))); } catch (e) {
      if (!/HTTP 404/.test(e.message)) console.warn(`[bigboard] page ${n}: ${e.message}`);
      break; // past the last page
    }
  }
  // Height / weight / class live in the page tables.
  const details = {};
  const rowRe = /<tr id="bb-player-[^"]*" data-player-key="([^"]+)"[\s\S]*?<\/tr>/g;
  for (const page of html) {
    for (const m of page.matchAll(rowRe)) {
      const cell = (cls) => decode(m[0].match(new RegExp(`class="${cls}"[^>]*>([\\s\\S]*?)</td>`))?.[1]?.replace(/<[^>]+>/g, ''));
      details[m[1]] = { ht: cell('ht-cell'), wt: Number(cell('wt-cell')) || null, cls: cell('cls-cell') };
    }
  }
  return (data.players || []).map((p) => {
    const d = details[p.key] || {};
    return { key: p.key, rank: p.rank, name: decode(p.name), school: decode(p.school), pos: POS_MAP[p.pos] || p.pos,
      heightIn: parseHeight(d.ht), displayHeight: d.ht ? d.ht.replace(/"$/, '"') : '', weight: d.wt, cls: d.cls || '' };
  }).filter((p) => p.name && p.rank);
}

/** Merge ESPN prospects into the DraftTek ranking; returns one list sorted by overall rank. */
export function mergeBoards(espn, board) {
  if (!board.length) return espn.map((e) => ({ ...e, baseRank: e.overallRank, ranks: { espn: e.overallRank } }));
  const byName = new Map(espn.map((p) => [normName(p.name), p]));
  const used = new Set();
  const out = board.map((b) => {
    const e = byName.get(normName(b.name));
    if (e) used.add(e.id);
    const pos = e?.pos || b.pos;
    return {
      id: e?.id || `dt-${b.key}`,
      name: e?.name || b.name,
      firstName: e?.firstName || b.name.split(' ')[0],
      lastName: e?.lastName || b.name.split(' ').slice(1).join(' '),
      pos, posName: e?.posName || POS_NAME[pos] || pos,
      college: e?.college || b.school,
      collegeLogo: e?.collegeLogo || '',
      heightIn: e?.heightIn || b.heightIn, displayHeight: e?.displayHeight || b.displayHeight,
      weight: e?.weight || b.weight,
      cls: b.cls,
      overallRank: b.rank,
      espnRank: e?.overallRank ?? null,
      grade: e?.grade ?? null,
      headshot: e?.headshot || '',
      analysis: e?.analysis || '',
      link: e?.link || '',
      sources: e ? ['DraftTek', 'ESPN'] : ['DraftTek'],
      ranks: { drafttek: b.rank, ...(e?.overallRank ? { espn: e.overallRank } : {}) },
    };
  });
  // ESPN-ranked players DraftTek doesn't list go after the ranked board, in ESPN order.
  for (const e of espn) if (!used.has(e.id)) out.push({ ...e, espnRank: e.overallRank, overallRank: null, sources: ['ESPN'], ranks: { espn: e.overallRank } });
  out.forEach((p, i) => { p.overallRank ??= i + 1; p.baseRank = p.overallRank; });
  // Position rank within the merged board.
  const seen = {};
  for (const p of out.sort((a, b) => a.overallRank - b.overallRank)) p.posRank = (seen[p.pos] = (seen[p.pos] || 0) + 1);
  return out;
}
