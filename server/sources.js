// Additional public ranking sources, so users can choose whose board drives the app.
// Each fetcher returns [{ rank, name, school, pos, cls }] in that outlet's order.
import { normName } from './bigboard.js';

async function getText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Mozilla/5.0 (NevermoreDraftLab personal draft tracker)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}
const clean = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

export const SOURCES = {
  drafttek: { label: 'DraftTek', url: 'https://www.drafttek.com/' },
  cbs: { label: 'CBS Sports', url: 'https://www.cbssports.com/nfl/draft/prospect-rankings/' },
  espn: { label: 'ESPN', url: 'https://www.espn.com/nfl/draft/bestavailable' },
  ourlads: { label: 'Ourlads', url: 'https://www.ourlads.com/ncaa-football-nfl-prospect-rankings-by-position/' },
};

/** CBS Sports prospect rankings (top 200). */
export async function fetchCbsBoard(season) {
  const html = await getText(SOURCES.cbs.url);
  if (!new RegExp(`${season} NFL`).test(html)) throw new Error(`CBS rankings are not for the ${season} class`);
  const out = [];
  for (const row of html.split(/<tr[\s>]/).slice(1)) {
    const rank = Number(clean(row.match(/class="[^"]*cell-rank"[^>]*>([\s\S]*?)<\/td>/)?.[1]));
    const name = clean(row.match(/class="PlayerName"[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/)?.[1]);
    if (!rank || !name) continue;
    const stats = [...row.matchAll(/class="cell-light-text cell-stats"[^>]*>([\s\S]*?)<\/td>/g)].map((m) => clean(m[1]));
    out.push({ rank, name, school: clean(row.match(/cell-school"[^>]*>([\s\S]*?)<\/td>/)?.[1]), cls: stats[0] || '', pos: stats[1] || '' });
  }
  return out;
}

/** Ourlads "Our Top Prospects" overall board for the upcoming class. */
export async function fetchOurladsBoard(season) {
  const html = await getText(SOURCES.ourlads.url);
  if (!new RegExp(`${season} Draft`).test(html)) throw new Error(`Ourlads board is not for the ${season} class`);
  const out = [];
  for (const card of html.split("<article class='rk-card'>").slice(1)) {
    const rank = Number(clean(card.match(/<div class='rk-rank'>([\s\S]*?)<\/div>/)?.[1]));
    const h3 = card.match(/<h3 class='rk-name'>([\s\S]*?)<\/h3>/)?.[1] || '';
    const name = clean(h3.replace(/<span class='rk-(r|num)[^']*'>[\s\S]*?<\/span>/g, ''));
    if (!rank || !name) continue;
    const segs = [...card.matchAll(/<span class='rk-seg'>([\s\S]*?)<\/span>/g)].map((m) => clean(m[1]));
    out.push({ rank, name, pos: segs[0] || '', cls: segs[1] || '', school: clean(card.match(/rk-team'>([\s\S]*?)<\/span><\/span>/)?.[1]) });
  }
  return out;
}

const POS_FIX = { 'DE/OLB': 'EDGE', DE: 'EDGE', OLB: 'EDGE', ILB: 'LB', MLB: 'LB', G: 'OG', IOL: 'OG', T: 'OT', DL: 'DT', NT: 'DT', FS: 'S', SS: 'S', SAF: 'S', DB: 'CB', OC: 'C' };

/** Adds `ranks[sourceId]` to every prospect; players only that outlet lists are appended. */
export function attachSource(prospects, sourceId, list) {
  const byName = new Map(prospects.map((p) => [normName(p.name), p]));
  for (const r of list) {
    let p = byName.get(normName(r.name));
    if (!p) {
      const pos = POS_FIX[r.pos?.toUpperCase()] || r.pos?.toUpperCase() || '';
      p = { id: `${sourceId}-${normName(r.name)}`, name: r.name, firstName: r.name.split(' ')[0], lastName: r.name.split(' ').slice(1).join(' '),
        pos, posName: pos, college: r.school || '', cls: r.cls || '', heightIn: null, displayHeight: '', weight: null,
        grade: null, headshot: '', analysis: '', link: '', ranks: {}, sources: [], baseRank: 9000 + r.rank };
      prospects.push(p);
      byName.set(normName(r.name), p);
    }
    p.ranks ??= {};
    p.ranks[sourceId] = r.rank;
    p.sources = [...new Set([...(p.sources || []), SOURCES[sourceId].label])];
  }
  return prospects;
}

/**
 * Re-orders the board by one source (or a user's custom list) and rewrites overallRank so the
 * whole app (fit, availability, mocks, candidates) follows that ranking. Players the source
 * doesn't rank keep their default order after the ranked ones.
 */
export function rerank(prospects, source = 'drafttek', customIds = []) {
  const custom = new Map(customIds.map((id, i) => [String(id), i + 1]));
  const key = (p) => (source === 'custom' ? custom.get(p.id) : p.ranks?.[source]) ?? Infinity;
  return [...prospects]
    .sort((a, b) => key(a) - key(b) || (a.baseRank ?? 9999) - (b.baseRank ?? 9999))
    .map((p, i) => ({ ...p, overallRank: i + 1, sourceRank: key(p) === Infinity ? null : key(p) }));
}
