// Thin clients for ESPN's public NFL JSON feeds, normalized into the shapes the app uses.
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/nfl';

export const RAVENS_ID = '33';

const https = (u) => u.replace(/^http:\/\//, 'https://');

async function getJSON(url, timeoutMs = 15000) {
  const res = await fetch(https(url), {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'user-agent': 'NevermoreDraftLab/1.0', accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await fn(items[idx], idx); } catch { out[idx] = null; }
    }
  });
  await Promise.all(workers);
  return out;
}

const attr = (list, name) => {
  const a = (list || []).find((x) => x.name === name);
  if (!a) return null;
  const v = Number(a.value ?? a.displayValue);
  return Number.isFinite(v) && v > 0 ? v : null;
};

const stripHtml = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

/** NFL draft year for a given date: after the April draft, the "next" draft is next year. */
export function draftYearFor(date = new Date()) {
  return date.getMonth() >= 4 ? date.getFullYear() + 1 : date.getFullYear();
}

/** Draft board: status, teams (with records), and picks (empty until order is official). */
export async function fetchDraft(season) {
  const d = await getJSON(`${SITE}/draft?season=${season}`);
  const positions = Object.fromEntries((d.positions || []).map((p) => [p.id, p.abbreviation]));
  const teams = (d.teams || []).map((t) => ({
    id: String(t.id),
    abbr: t.abbreviation,
    name: t.shortDisplayName || t.name,
    displayName: t.displayName,
    logo: t.logo,
    record: t.record?.summary || '',
    standing: t.record?.standing || '',
  }));
  const picks = (d.picks || []).map((p) => {
    const a = p.athlete;
    return {
      overall: p.overall,
      round: p.round,
      pick: p.pick,
      teamId: String(p.teamId),
      status: p.status || (a ? 'SELECTION_MADE' : 'PENDING'),
      traded: !!p.traded,
      tradeNote: p.tradeNote || '',
      athlete: a ? {
        id: String(a.id),
        name: a.displayName,
        pos: positions[a.position?.id] || a.position?.abbreviation || '',
        college: a.team?.shortDisplayName || a.team?.location || '',
        height: a.displayHeight || '',
        weight: a.displayWeight || '',
        headshot: a.headshot?.href || '',
        link: a.link || '',
        overallRank: attr(a.attributes, 'overall'),
        posRank: attr(a.attributes, 'rank'),
        grade: attr(a.attributes, 'grade'),
      } : null,
    };
  });
  return {
    season: d.year || season,
    name: d.displayName,
    rounds: d.rounds || 7,
    status: {
      state: d.status?.state || 'pre',          // pre | in | post
      name: d.status?.name || 'SCHEDULED',
      description: d.status?.description || '',
      round: d.status?.round || 1,
    },
    teams,
    picks,
  };
}

/** Prospect big board from the core API (each athlete is a separate $ref). */
export async function fetchProspects(season) {
  const first = await getJSON(`${CORE}/seasons/${season}/draft/athletes?limit=1000`);
  const refs = (first.items || []).map((x) => x.$ref);
  const raw = await mapLimit(refs, 12, (ref) => getJSON(ref));
  const collegeRefs = [...new Set(raw.filter(Boolean).map((a) => a.team?.$ref).filter(Boolean))];
  const colleges = {};
  await mapLimit(collegeRefs, 12, async (ref) => {
    const c = await getJSON(ref);
    colleges[ref] = { name: c.shortDisplayName || c.location || c.name, abbr: c.abbreviation, color: c.color };
  });
  return raw.filter(Boolean).map((a) => {
    const college = colleges[a.team?.$ref] || {};
    const collegeAthleteId = (a.athlete?.$ref || '').match(/athletes\/(\d+)/)?.[1];
    const analysis = (a.analysis || []).find((x) => x.type === 'predraft');
    return {
      id: String(a.id),
      name: a.displayName || a.fullName,
      firstName: a.firstName,
      lastName: a.lastName,
      pos: a.position?.abbreviation || '',
      posName: a.position?.displayName || '',
      college: college.name || '',
      collegeAbbr: college.abbr || '',
      collegeLogo: a.logo?.href || '',
      heightIn: a.height || null,
      displayHeight: a.displayHeight || '',
      weight: a.weight || null,
      overallRank: attr(a.attributes, 'overall'),
      posRank: attr(a.attributes, 'rank'),
      grade: attr(a.attributes, 'grade'),
      headshot: collegeAthleteId ? `https://a.espncdn.com/i/headshots/college-football/players/full/${collegeAthleteId}.png` : '',
      analysis: stripHtml(analysis?.text),
      link: (a.links || []).find((l) => l.rel?.includes('playercard'))?.href || '',
    };
  }).sort((x, y) => (x.overallRank ?? 9999) - (y.overallRank ?? 9999));
}

const DRAFT_RE = /\b(draft|mock|prospect|combine|senior bowl|big board|declares?|top \d+ picks?|pick no\.)/i;

function normArticle(a, tag) {
  return {
    id: String(a.id || a.links?.web?.href),
    headline: a.headline,
    description: a.description || '',
    published: a.published || a.lastModified,
    url: a.links?.web?.href || '',
    image: a.images?.[0]?.url || '',
    byline: a.byline || '',
    tags: [tag],
  };
}

/** Ravens team news plus league-wide draft news, de-duplicated and tagged. */
export async function fetchNews() {
  const [team, league] = await Promise.all([
    getJSON(`${SITE}/news?team=${RAVENS_ID}&limit=40`),
    getJSON(`${SITE}/news?limit=60`),
  ]);
  const byId = new Map();
  for (const a of team.articles || []) {
    const n = normArticle(a, 'ravens');
    if (DRAFT_RE.test(`${a.headline} ${a.description}`)) n.tags.push('draft');
    byId.set(n.id, n);
  }
  for (const a of league.articles || []) {
    if (!DRAFT_RE.test(`${a.headline} ${a.description}`)) continue;
    const n = normArticle(a, 'draft');
    if (byId.has(n.id)) byId.get(n.id).tags.push('draft');
    else byId.set(n.id, n);
  }
  return [...byId.values()]
    .filter((n) => n.headline && n.url)
    .map((n) => ({ ...n, tags: [...new Set(n.tags)] }))
    .sort((a, b) => new Date(b.published) - new Date(a.published));
}

/** Roster composition for one team: counts/ages per draft position group. */
const ROSTER_GROUP = { QB: 'QB', RB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE', OT: 'OT', T: 'OT', G: 'IOL', OG: 'IOL', C: 'IOL',
  DE: 'EDGE', OLB: 'EDGE', LB: 'LB', ILB: 'LB', MLB: 'LB', DT: 'DT', NT: 'DT', CB: 'CB', S: 'S', FS: 'S', SS: 'S', SAF: 'S' };

export async function fetchRoster(teamId) {
  const d = await getJSON(`${SITE}/teams/${teamId}/roster`);
  const groups = {};
  for (const section of d.athletes || []) {
    const active = section.position === 'offense' || section.position === 'defense';
    const injured = section.position === 'injuredReserveOrOut';
    if (!active && !injured) continue;
    for (const p of section.items || []) {
      const g = ROSTER_GROUP[p.position?.abbreviation];
      if (!g) continue;
      groups[g] ??= { count: 0, injured: 0, ages: [], vets30: 0, players: [] };
      const G = groups[g];
      if (active) G.count++; else G.injured++;
      if (p.age) { G.ages.push(p.age); if (p.age >= 30) G.vets30++; }
      G.players.push({ name: p.displayName, age: p.age, exp: p.experience?.years ?? null, injured });
    }
  }
  for (const g of Object.values(groups)) {
    g.avgAge = g.ages.length ? +(g.ages.reduce((s, x) => s + x, 0) / g.ages.length).toFixed(1) : null;
    delete g.ages;
  }
  return groups;
}

/** League standings: record, conference, playoff seed (1-7 = in the field if the season ended today). */
export async function fetchStandings() {
  const d = await getJSON('https://site.api.espn.com/apis/v2/sports/football/nfl/standings');
  const out = {};
  for (const conf of d.children || []) {
    for (const e of conf.standings?.entries || []) {
      const st = Object.fromEntries((e.stats || []).map((s) => [s.name, s.value ?? Number(s.displayValue)]));
      out[String(e.team.id)] = {
        id: String(e.team.id), abbr: e.team.abbreviation, conference: conf.abbreviation || conf.name,
        wins: st.wins || 0, losses: st.losses || 0, ties: st.ties || 0,
        winPct: Number(st.winPercent) || 0, playoffSeed: Number(st.playoffSeed) || 99,
        clincher: (e.stats || []).find((s) => s.name === 'clincher')?.displayValue || '',
      };
    }
  }
  return out;
}

/** One team's regular-season schedule: opponent ids plus which games are still to play. */
export async function fetchSchedule(teamId, nflSeason) {
  const d = await getJSON(`${SITE}/teams/${teamId}/schedule?season=${nflSeason}&seasontype=2`);
  return (d.events || []).map((ev) => {
    const comp = ev.competitions?.[0];
    const me = comp?.competitors?.find((c) => String(c.team?.id) === String(teamId));
    const opp = comp?.competitors?.find((c) => String(c.team?.id) !== String(teamId));
    return { date: ev.date, opponentId: String(opp?.team?.id || ''), opponent: opp?.team?.abbreviation || '',
      home: me?.homeAway === 'home', completed: !!comp?.status?.type?.completed,
      result: comp?.status?.type?.completed ? (me?.winner ? 'W' : opp?.winner ? 'L' : 'T') : null,
      score: comp?.status?.type?.completed ? `${me?.score?.displayValue ?? ''}-${opp?.score?.displayValue ?? ''}` : '' };
  }).filter((g) => g.opponentId);
}
