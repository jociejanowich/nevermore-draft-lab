// Nevermore Draft Lab — client. Vanilla JS SPA with hash routing and server-sent live updates.
const $ = (s, el = document) => el.querySelector(s);
const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };

const POSITIONS = ['QB', 'RB', 'WR', 'TE', 'OT', 'IOL', 'EDGE', 'DT', 'LB', 'CB', 'S'];
const TIERS = ['Must Have', 'Target', 'Value', 'Sleeper'];

localStorage.removeItem('nv-last-mock');

const S = {
  user: null, st: null, prospects: [], raw: [], boards: [], rankSource: store.get('nv-rank-source', 'drafttek'), pmap: new Map(), news: [], needs: null, wishlist: [], mocks: [],
  compare: store.get('nv-compare', []),
  fresh: new Set(),
  ui: {
    round: null, ravensOnly: false,
    pos: 'ALL', q: '', hideGone: true, sort: 'overallRank', dir: 1, limit: 150,
    newsTab: 'all', editNeeds: false, cmpQ: '', tsort: store.get('nv-target-sort', 'mine'),
    mock: { rounds: 1, randomness: 35, mode: 'auto', seed: null, userPicks: {}, result: null, busy: false },
  },
};

// ------------------------------------------------------------------ data
async function api(path, opts = {}) {
  const r = await fetch(path, {
    method: opts.method || 'GET', credentials: 'same-origin',
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || r.statusText), { status: r.status });
  return data;
}

const load = {
  state: async () => { S.st = await api('/api/state'); applyRanking(); },
  prospects: async () => { S.raw = await api('/api/prospects'); applyRanking(); },
  boards: async () => { S.boards = S.user ? await api('/api/boards') : []; applyRanking(); },
  news: async () => { S.news = await api('/api/news'); },
  needs: async () => { S.needs = await api('/api/needs'); },
  me: async () => { S.user = (await api('/api/auth/me')).user; },
  wishlist: async () => { S.wishlist = S.user ? await api('/api/wishlist') : []; },
  mocks: async () => { S.mocks = S.user ? await api('/api/mocks') : []; },
};

// ------------------------------------------------------------------ ranking sources
const SRC_ABBR = { drafttek: 'DT', cbs: 'CBS', espn: 'ESPN', ourlads: 'OL' };
const normName = (n) => String(n || '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '').replace(/[^a-z]/g, '');

/** Same ordering rule as the server: the chosen source's ranked players first, then everyone else by default order. */
function rerank(list, source, customIds = []) {
  const custom = new Map(customIds.map((id, i) => [String(id), i + 1]));
  const key = (p) => (source === 'custom' ? custom.get(p.id) : p.ranks?.[source]) ?? Infinity;
  return [...list].sort((a, b) => key(a) - key(b) || (a.baseRank ?? 9999) - (b.baseRank ?? 9999))
    .map((p, i) => ({ ...p, overallRank: i + 1, sourceRank: key(p) === Infinity ? null : key(p) }));
}

function activeSource() {
  const src = S.rankSource || 'drafttek';
  if (src.startsWith('board:')) {
    const b = S.boards.find((x) => `board:${x.id}` === src);
    if (b) return { id: src, kind: 'custom', label: b.name, ids: b.items, count: b.items.length };
  }
  const avail = S.st?.rankSources || {};
  const id = avail[src] ? src : avail.drafttek ? 'drafttek' : Object.keys(avail)[0] || 'drafttek';
  return { id, kind: id, label: avail[id]?.label || 'Default', ids: [], count: avail[id]?.count || 0 };
}

function applyRanking() {
  if (!S.raw.length) return;
  const a = activeSource();
  S.prospects = rerank(S.raw, a.kind === 'custom' ? 'custom' : a.kind, a.ids);
  S.pmap = new Map(S.prospects.map((p) => [p.id, p]));
}

function sourcePicker(attrs = '') {
  const a = activeSource();
  const srcs = Object.entries(S.st?.rankSources || {});
  return `<select class="input src-pick" data-in="rank-source" title="Whose rankings drive the app" ${attrs}>
    <optgroup label="Published rankings">${srcs.map(([id, x]) => `<option value="${id}" ${a.id === id ? 'selected' : ''}>${h(x.label)} (${x.count})</option>`).join('')}</optgroup>
    ${S.boards.length ? `<optgroup label="My rankings">${S.boards.map((b) => `<option value="board:${b.id}" ${a.id === `board:${b.id}` ? 'selected' : ''}>★ ${h(b.name)} (${b.items.length})</option>`).join('')}</optgroup>` : ''}
  </select>`;
}

const rankChips = (p) => Object.keys(S.st?.rankSources || {}).filter((id) => p.ranks?.[id])
  .map((id) => `<span class="rchip" title="${h(S.st.rankSources[id].label)} rank">${SRC_ABBR[id] || id} ${p.ranks[id]}</span>`).join('');

// ------------------------------------------------------------------ derived helpers
const RAV = () => S.st?.ravensId || '33';
const team = (id) => S.st?.draft?.teams.find((t) => t.id === String(id)) || { abbr: '?', name: 'TBD', logo: '' };
const ravensPicks = () => (S.st?.order || []).filter((p) => p.teamId === RAV());
const nextRavensPick = () => ravensPicks().find((p) => !p.athlete) || null;
const isLive = () => S.st?.draft?.status?.state === 'in';
const onClock = () => (isLive() ? S.st.order.find((p) => !p.athlete) : null);
const wishSet = () => new Set(S.wishlist.map((w) => w.id));

function group(pos) {
  const p = String(pos || '').toUpperCase();
  if (p === 'OG' || p === 'G' || p === 'C') return 'IOL';
  if (p === 'DE') return 'EDGE';
  if (p === 'NT') return 'DT';
  if (p === 'FS' || p === 'SS') return 'S';
  return POSITIONS.includes(p) ? p : p;
}
const needOf = (pos) => S.needs?.blended?.[group(pos)] ?? 0.3;
const fit = (p) => {
  const value = Math.max(0, 1 - ((p.overallRank ?? 400) - 1) / 260);
  return Math.round(100 * (0.55 * value + 0.45 * needOf(p.pos)));
};
/** Rough probability a prospect is still on the board at a given overall pick. */
function availability(p, pickNo) {
  if (!pickNo) return null;
  if (p.drafted) return { pct: 0, cls: 'lo', label: 'Drafted' };
  const rank = p.overallRank ?? 150;
  const x = (rank - pickNo) / (pickNo * 0.22 + 4);
  const pct = Math.round(100 / (1 + Math.exp(-x * 1.6)));
  return { pct, cls: pct >= 65 ? 'hi' : pct >= 35 ? 'mid' : 'lo', label: pct >= 65 ? 'Likely there' : pct >= 35 ? 'Coin flip' : 'Likely gone' };
}
const posTag = (pos) => `<span class="pos ${h(group(pos))}">${h(pos)}</span>`;
const hs = (p, cls = '') => `<img class="hs ${cls}" src="${h(p.headshot || '')}" alt="" loading="lazy" onerror="this.removeAttribute('src')">`;
const timeAgo = (iso) => {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
const loader = (t = 'LOADING') => `<div class="loader">${t}</div>`;
const pickLabel = (p) => `#${p.overall} <small class="muted">(R${p.round}.${String(p.pick).padStart(2, '0')})</small>`;

// ------------------------------------------------------------------ toasts / modal
function toast(title, body, cls = '', ms = 7000) {
  const el = document.createElement('div');
  el.className = `toast ${cls}`;
  el.innerHTML = `<b>${h(title)}</b>${body}`;
  $('#toasts').append(el);
  while ($('#toasts').children.length > 4) $('#toasts').firstElementChild.remove();
  setTimeout(() => el.remove(), ms);
}
function modal(html, cls = '') {
  $('#modal-root').innerHTML = `<div class="modal-bg" data-act="close-modal"><div class="modal panel ${cls}" data-stop>
    <button class="btn icon ghost close" data-act="close-modal" aria-label="Close">✕</button>${html}</div></div>`;
}
const closeModal = () => { $('#modal-root').innerHTML = ''; };

// ------------------------------------------------------------------ chrome (ticker, user, footer)
function renderChrome() {
  const st = S.st;
  const route = currentRoute();
  document.querySelectorAll('.nav nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === route));
  $('#cmp-count').textContent = S.compare.length || '';

  if (st?.draft) {
    const s = st.draft.status;
    const next = nextRavensPick();
    const statusChip = s.state === 'in' ? `<span class="chip live">● LIVE · ROUND ${s.round}</span>`
      : s.state === 'post' ? '<span class="chip">COMPLETE</span>' : '<span class="chip">SCHEDULED</span>';
    const latestPick = [...st.order].reverse().find((p) => p.athlete);
    const headline = S.news[0];
    $('#ticker').innerHTML = `
      <span class="chip gold">${h(st.season)} NFL DRAFT</span>${statusChip}
      ${next ? `<span class="chip gold">BAL ${st.orderSource === 'projected' ? 'PROJ.' : 'NEXT'} · #${next.overall}</span>` : ''}
      ${latestPick ? `<span class="hide-sm muted">Last: <b style="color:var(--text)">#${latestPick.overall} ${h(team(latestPick.teamId).abbr)}</b> — ${h(latestPick.athlete.name)}</span>`
        : headline ? `<a class="hide-sm muted" href="${h(headline.url)}" target="_blank" rel="noopener" style="overflow:hidden;text-overflow:ellipsis">${h(headline.headline)}</a>` : ''}`;
  }

  if (S.st?.rankSources && document.activeElement?.dataset?.in !== 'rank-source') $('#rankbox').innerHTML = `<label class="hide-sm mini" style="margin-right:6px">RANKINGS</label>${sourcePicker()}`;
  $('#userbox').innerHTML = S.user
    ? `<div class="userchip"><span class="avatar">${h(S.user.username[0].toUpperCase())}</span><span class="hide-sm">${h(S.user.username)}${S.user.isAdmin ? ' <span class="chip gold" style="padding:0 6px">ADMIN</span>' : ''}</span>
       <button class="btn sm ghost" data-act="logout">Sign out</button></div>`
    : '<button class="btn sm primary" data-act="auth">Sign in / Join</button>';

  if (st) {
    const rows = [['Draft', 'draft'], ['News', 'news'], ['Prospects', 'prospects'], ['Rosters', 'rosters']];
    $('#sync-foot').innerHTML = `<div style="letter-spacing:.18em;margin-bottom:4px">DATA LINK · ESPN</div>${rows.map(([l, k]) =>
      `<div>${l}: <b>${timeAgo(st.sync?.[k])}</b>${st.errors?.[k] ? ' <span class="err" title="' + h(st.errors[k]) + '">⚠</span>' : ''}</div>`).join('')}
      <div style="margin-top:6px">${S.prospects.length} prospects tracked</div>`;
  }
}
function setLive(on) {
  const el = $('#live');
  el.className = `live ${on ? 'on' : 'off'}`;
  $('.lbl', el).textContent = on ? 'LIVE SYNC' : 'RECONNECTING';
}

const actionsExtra = {};

// ------------------------------------------------------------------ views: board
function viewBoard() {
  const st = S.st;
  if (!st?.draft) return loader('CONNECTING TO DRAFT FEED');
  const s = st.draft.status;
  const live = s.state === 'in';
  const round = S.ui.round ?? (live ? s.round : 1);
  const otc = onClock();
  const next = nextRavensPick();
  const wish = wishSet();
  let picks = st.order.filter((p) => round === 'all' || p.round === round);
  if (S.ui.ravensOnly) picks = picks.filter((p) => p.teamId === RAV());
  const made = st.order.filter((p) => p.athlete);
  const wishLeft = S.wishlist.filter((w) => S.pmap.get(w.id) && !S.pmap.get(w.id).drafted).length;
  const away = next && otc ? next.overall - otc.overall : null;

  const card = (p) => {
    const t = team(p.teamId);
    const rav = p.teamId === RAV();
    const isOtc = otc && otc.overall === p.overall;
    const a = p.athlete;
    const flagged = a && wish.has(a.id);
    return `<div class="pick ${a ? 'made' : ''} ${rav ? 'rav' : ''} ${isOtc ? 'otc' : ''} ${S.fresh.has(p.overall) ? 'fresh' : ''}" ${a ? `data-act="detail" data-id="${h(a.id)}" style="cursor:pointer"` : ''}>
      <div class="no">${p.overall}<small>R${p.round}·P${p.pick}</small></div>
      ${t.logo ? `<img class="tl" src="${h(t.logo)}" alt="${h(t.abbr)}" loading="lazy">` : '<span></span>'}
      <div class="who">
        <div class="t">${h(t.abbr)}<small>${h(t.record || '')}</small>${p.traded ? ' <span class="chip" style="padding:0 5px;font-size:10px" title="' + h(p.tradeNote) + '">TRADE</span>' : ''}</div>
        ${a ? `<div class="p">${h(a.name)}</div><div class="c">${h(a.pos)} · ${h(a.college)}</div>`
          : isOtc ? '<div class="otc-tag">◉ ON THE CLOCK</div>'
          : `<div class="c">${p.status === 'PROJECTED' ? 'Projected slot' : 'Awaiting pick'}</div>`}
      </div>
      <div class="flag">${flagged ? '★' : a ? posTag(a.pos) : ''}</div>
    </div>`;
  };

  const feed = [...made].reverse().slice(0, 14);
  const side = `
    ${otc ? `<div class="panel pad otc-panel" style="margin-bottom:16px">
      <h2 class="sec">On the clock</h2>
      <div style="display:flex;gap:14px;align-items:center">
        <img src="${h(team(otc.teamId).logo)}" width="56" height="56" alt="">
        <div><div style="font:800 26px var(--disp)">#${otc.overall} ${h(team(otc.teamId).abbr)}</div>
        <div class="muted">${h(team(otc.teamId).displayName || '')}</div></div>
      </div></div>` : ''}
    <div class="panel pad" style="margin-bottom:16px">
      <h2 class="sec">Ravens draft capital</h2>
      ${ravensPicks().length ? ravensPicks().map((p) => `
        <div style="display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid rgba(42,35,86,.6)">
          <span class="mono">${pickLabel(p)}</span>
          ${p.athlete ? `<a data-act="detail" data-id="${h(p.athlete.id)}" style="cursor:pointer"><b>${h(p.athlete.name)}</b> ${posTag(p.athlete.pos)}</a>` : '<span class="muted">—</span>'}
        </div>`).join('') : '<div class="muted">No picks found yet.</div>'}
    </div>
    <div class="panel pad">
      <h2 class="sec">Pick feed</h2>
      ${feed.length ? `<div class="feed">${feed.map((p) => `
        <div class="item ${p.teamId === RAV() ? 'rav' : ''}" data-act="detail" data-id="${h(p.athlete.id)}" style="cursor:pointer">
          <div class="no">${p.overall}</div><img src="${h(team(p.teamId).logo)}" width="26" height="26" alt="">
          <div><b>${h(p.athlete.name)}</b> ${posTag(p.athlete.pos)}<div class="muted" style="font-size:13px">${h(team(p.teamId).abbr)} · ${h(p.athlete.college)}</div></div>
        </div>`).join('')}</div>`
        : `<div class="note">No selections yet. ${st.orderSource === 'projected' ? 'The order shown is projected from current standings and re-syncs automatically; it switches to the official order (with trades) once ESPN publishes it.' : st.orderSource === 'mixed' ? 'Rounds the NFL has published use the official order; the rest are still projected from standings.' : ''} Picks stream in here live on draft night.</div>`}
    </div>`;

  const roundBtns = [...Array(st.draft.rounds || 7)].map((_, i) => `<button class="${round === i + 1 ? 'on' : ''}" data-act="round" data-r="${i + 1}">R${i + 1}</button>`).join('');
  return `
    <div class="h-row"><h1>Live <span>Draft Board</span></h1><div class="spacer"></div>
      <span class="chip ${st.orderSource === 'official' ? 'live' : 'gold'}">${{ official: 'OFFICIAL ORDER', mixed: 'OFFICIAL + PROJECTED ROUNDS' }[st.orderSource] || 'PROJECTED FROM STANDINGS'}</span></div>
    ${welcomeCard()}
    ${ravensHero()}
    ${pickCandidates()}
    <div class="status-strip">
      <div class="panel stat"><label>Draft status</label><div class="v">${h(s.state === 'in' ? 'LIVE' : s.state === 'post' ? 'COMPLETE' : 'PRE-DRAFT')}</div><div class="s">${h(s.description || '')}</div></div>
      <div class="panel stat"><label>Ravens next pick</label><div class="v gold">${next ? '#' + next.overall : '—'}</div><div class="s">${next ? `Round ${next.round}, pick ${next.pick}${away != null ? ` · ${away === 0 ? 'ON THE CLOCK' : away + ' picks away'}` : ''}` : 'No remaining picks'}</div></div>
      <div class="panel stat"><label>Selections made</label><div class="v">${made.length}<span class="muted" style="font-size:15px"> / ${st.order.length}</span></div><div class="s">Synced ${timeAgo(st.sync?.draft)}</div></div>
      <div class="panel stat"><label>Your targets left</label><div class="v">${S.user ? wishLeft : '—'}</div><div class="s">${S.user ? `of ${S.wishlist.length} on your list` : '<a data-act="auth" style="cursor:pointer">Sign in</a> to track targets'}</div></div>
    </div>
    <div class="grid2">
      <div>
        <div class="toolbar">
          <div class="seg">${roundBtns}<button class="${round === 'all' ? 'on' : ''}" data-act="round" data-r="all">ALL</button></div>
          <button class="btn sm ${S.ui.ravensOnly ? 'on' : ''}" data-act="ravens-only">Ravens picks only</button>
        </div>
        <div class="board">${picks.map(card).join('') || '<div class="empty">No picks to show.</div>'}</div>
      </div>
      <div>${side}</div>
    </div>`;
}

// ------------------------------------------------------------------ views: prospects (big board)
function viewProspects() {
  if (!S.prospects.length) return loader('LOADING PROSPECTS');
  const next = nextRavensPick();
  return `
    <div class="h-row"><h1>Prospect <span>Big Board</span></h1><div class="spacer"></div>
      <span class="note">${S.prospects.length} prospects · ranked by <b class="gold">${h(activeSource().label)}</b> (change at top right) · Ravens Fit blends value with team needs${next ? ` · Availability at BAL #${next.overall}` : ''}</span></div>
    <div class="toolbar">
      <input class="input" style="width:240px" placeholder="Search name or school…" data-in="q" value="${h(S.ui.q)}">
      <div class="seg">${['ALL', ...POSITIONS].map((p) => `<button class="${S.ui.pos === p ? 'on' : ''}" data-act="pos" data-pos="${p}">${p}</button>`).join('')}</div>
      <label class="note" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-in="hideGone" ${S.ui.hideGone ? 'checked' : ''}> Hide drafted</label>
    </div>
    <div class="panel plain tbl-wrap" id="ptable">${prospectTable()}</div>`;
}

function prospectTable() {
  const next = nextRavensPick();
  const wish = wishSet();
  const q = S.ui.q.trim().toLowerCase();
  const val = {
    overallRank: (p) => p.overallRank ?? 9999, espnRank: (p) => p.espnRank ?? 9999, fit: (p) => -fit(p),
    name: (p) => p.lastName || p.name, posRank: (p) => p.posRank ?? 999,
  };
  let rows = S.prospects.filter((p) => (S.ui.pos === 'ALL' || group(p.pos) === S.ui.pos)
    && (!S.ui.hideGone || !p.drafted) && (!q || `${p.name} ${p.college}`.toLowerCase().includes(q)));
  const f = val[S.ui.sort] || val.overallRank;
  rows = rows.sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * S.ui.dir);
  const th = (k, l, cls = '') => `<th class="sortable ${cls}" data-act="sort" data-k="${k}">${l}${S.ui.sort === k ? (S.ui.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  if (!rows.length) return '<div class="empty"><b>No prospects match</b>Try a different filter.</div>';
  const total = rows.length;
  rows = rows.slice(0, S.ui.limit);
  return `<table class="tbl"><thead><tr>
      ${th('overallRank', 'Rk', 'num')}${th('name', 'Player')}<th>Pos</th><th>Cls</th><th>Ht / Wt</th><th>Other boards</th>${th('posRank', 'Pos Rk', 'num')}<th>Proj. round</th>
      ${th('fit', 'Ravens fit')}<th>${next ? `Avail @ #${next.overall}` : 'Avail'}</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.map((p) => {
      const av = availability(p, next?.overall);
      const ft = fit(p);
      return `<tr class="${p.drafted ? 'gone' : ''} ${p.drafted?.teamId === RAV() ? 'rav' : ''}">
        <td class="num"><b>${p.overallRank ?? '—'}</b></td>
        <td><div class="player" data-act="detail" data-id="${h(p.id)}">${hs(p)}<div><b>${h(p.name)}</b><small>${h(p.college)}</small></div></div></td>
        <td>${posTag(p.pos)}</td>
        <td class="mono">${h(p.cls || '')}</td>
        <td class="mono" style="white-space:nowrap">${h(p.displayHeight || '—')} · ${p.weight ?? '—'}</td>
        <td><div class="rchips">${rankChips(p) || '<span class="muted">—</span>'}</div></td>
        <td class="num">${p.posRank ? `${h(p.pos)}${p.posRank}` : '—'}</td>
        <td class="mono">${projRound(p)}</td>
        <td><div class="fit"><div class="bar ${ft >= 70 ? 'gold' : ''}"><i style="width:${ft}%"></i></div><span class="mono">${ft}</span></div></td>
        <td>${av ? `<span class="avail ${av.cls}" title="${av.label}">${av.pct}%</span>` : '—'}</td>
        <td>${p.drafted ? `<span class="chip ${p.drafted.teamId === RAV() ? 'gold' : ''}">#${p.drafted.overall} ${h(team(p.drafted.teamId).abbr)}</span>` : '<span class="chip live">AVAILABLE</span>'}</td>
        <td style="white-space:nowrap">
          <button class="btn icon sm ${wish.has(p.id) ? 'on' : ''}" title="${wish.has(p.id) ? 'Remove from' : 'Add to'} my targets" data-act="toggle-wish" data-id="${h(p.id)}">${wish.has(p.id) ? '★' : '☆'}</button>
          <button class="btn icon sm ${S.compare.includes(p.id) ? 'on' : ''}" title="Compare" data-act="toggle-cmp" data-id="${h(p.id)}">⇄</button>
        </td></tr>`;
    }).join('')}</tbody></table>
    ${total > rows.length ? `<div class="toolbar" style="justify-content:center;padding:14px"><span class="note">Showing ${rows.length} of ${total}</span><button class="btn sm" data-act="more">Show 150 more</button><button class="btn sm ghost" data-act="all-rows">Show all</button></div>` : ''}`;
}

/** Round a prospect's consensus rank lands in (32 picks a round, roughly). */
const projRound = (p) => (p.overallRank ? (p.overallRank > 7 * 32 + 20 ? 'UDFA' : `R${Math.min(7, Math.ceil(p.overallRank / 32))}`) : '—');

// ------------------------------------------------------------------ first-visit help
function welcomeCard() {
  if (store.get('nv-welcome-done', false)) return '';
  return `<div class="panel pad welcome" style="margin-bottom:20px">
    <h2 class="sec">Welcome to the Nest 👋</h2>
    <ol>
      <li>The <b class="gold">big gold number</b> is ${S.st?.orderSource === 'projected' ? 'where the Ravens would pick if the season ended today. It updates on its own after every game.' : 'the Ravens\' first pick in the official draft order.'}</li>
      <li><b>Tap any player</b> to see his details and scouting report.</li>
      <li>Tap <b>Sign in / Join</b> (top right) to make a free account. Then tap ☆ next to players you like to save them to <b>My Targets</b>.</li>
      <li>Try the <b>Mock Lab</b> to simulate the whole draft, and even make the Ravens' picks yourself.</li>
    </ol>
    <button class="btn primary" data-act="welcome-done">Got it</button>
  </div>`;
}
actionsExtra['welcome-done'] = () => { store.set('nv-welcome-done', true); render(true); };

// ------------------------------------------------------------------ Ravens pick projection
function ravensHero() {
  const st = S.st;
  const picks = ravensPicks();
  const first = picks[0];
  const me = st.projection?.[RAV()];
  if (!first) return '';
  const projected = st.orderSource === 'projected';
  const partly = st.orderSource === 'mixed';
  const ties = (me?.tiedWith || []).map((id) => ({ id, ...(st.projection[id] || {}) })).sort((a, b) => a.rank - b.rank);
  const tieGroup = [{ id: RAV(), ...me }, ...ties].sort((a, b) => a.rank - b.rank);
  const sched = st.ravensSchedule || [];
  const left = sched.filter((g) => !g.completed);
  const done = sched.filter((g) => g.completed);
  const r1 = (x) => (x ?? 0).toFixed(3).replace(/^0/, '');
  return `<div class="panel pad hero" style="margin-bottom:20px">
    <div class="hero-grid">
      <div class="hero-pick">
        <label>${projected ? 'If the season ended today' : st.draft.status.state === 'pre' ? 'Official draft position' : 'Ravens first pick'}</label>
        <div class="big">#${first.overall}</div>
        <div class="sub">Round 1 · Pick ${first.pick}${first.traded ? ' · via trade' : ''}</div>
      </div>
      <div>
        ${me ? `<div class="hero-line"><b>${h(me.record)}</b> record · ${me.playoff ? `<span class="chip">AFC #${me.seed} SEED</span> playoff teams pick 19–32` : 'non-playoff team'} · SOS <b>${r1(me.sos)}</b></div>` : ''}
        ${projected && ties.length ? `<div class="hero-line muted">Tied at ${h(me.record)} with ${ties.map((t) => h(team(t.id).abbr)).join(', ')}. Ties break by strength of schedule — easier schedule picks first:
          <div class="tie-row">${tieGroup.map((t) => `<span class="chip ${t.id === RAV() ? 'gold' : ''}">#${t.rank} ${h(team(t.id).abbr)} · ${r1(t.sos)}</span>`).join('')}</div>
          Tied teams rotate order each round, so BAL's spot shifts in rounds 2–7.</div>` : ''}
        <div class="hero-line"><label class="mini">All Ravens picks</label>
          <div class="tie-row">${picks.map((p) => `<span class="chip ${p.round === 1 ? 'gold' : ''}">R${p.round} · #${p.overall}</span>`).join('')}</div></div>
        ${left.length ? `<div class="hero-line"><label class="mini">Remaining games · order updates after each one</label>
          <div class="tie-row">${left.map((g) => `<span class="chip">${g.home ? 'vs' : '@'} ${h(g.opponent)} <span class="muted">${new Date(g.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></span>`).join('')}</div></div>`
          : done.length ? '<div class="hero-line muted">Regular season complete.</div>' : ''}
        ${partly ? `<div class="note" style="margin-top:8px">Picks in rounds the NFL has published are official. The other rounds are projected from standings and switch over automatically.</div>` : ''}
        ${projected ? `<div class="note" style="margin-top:8px">Projection uses live NFL standings: non-playoff teams pick 1–18 by record, current playoff seeds 19–32; ties broken by strength of schedule. Compensatory picks and trades appear once the NFL publishes the official order.</div>` : ''}
      </div>
    </div></div>`;
}

/** For every Ravens pick, the best-fitting prospects who should realistically still be there. */
function pickCandidates() {
  const picks = ravensPicks().filter((p) => !p.athlete);
  if (!picks.length || !S.prospects.length) return '';
  const pool = S.prospects.filter((p) => !p.drafted);
  const wish = wishSet();
  const cols = picks.map((pk) => {
    const lo = Math.max(1, pk.overall - Math.max(6, pk.overall * 0.12));
    const hi = pk.overall + Math.max(14, pk.overall * 0.3);
    const cands = pool.filter((p) => p.overallRank >= lo && p.overallRank <= hi)
      .map((p) => ({ p, score: needOf(p.pos) * 0.45 + (1 - (p.overallRank - lo) / (hi - lo)) * 0.4 + availability(p, pk.overall).pct / 400 + (wish.has(p.id) ? 0.3 : 0) }))
      .sort((a, b) => b.score - a.score).slice(0, 5);
    return `<div class="cand-col"><div class="cand-head"><b>R${pk.round} · #${pk.overall}</b><span class="muted">ranks ${Math.round(lo)}–${Math.round(hi)}</span></div>
      ${cands.map(({ p }) => { const av = availability(p, pk.overall); return `<div class="cand" data-act="detail" data-id="${h(p.id)}">
        ${posTag(p.pos)}<div class="cand-n"><b>${wish.has(p.id) ? '<span class="gold">★</span> ' : ''}${h(p.name)}</b><small>${h(p.college)} · #${p.overallRank}</small></div>
        <span class="avail ${av.cls}" title="Chance he's available at #${pk.overall}">${av.pct}%</span></div>`; }).join('') || '<div class="note">No ranked prospects in range.</div>'}
    </div>`;
  }).join('');
  return `<div class="panel pad" style="margin-bottom:20px"><h2 class="sec">Candidates at every Ravens pick</h2>
    <p class="note" style="margin:-6px 0 12px">Prospects ranked around each slot, weighted toward Baltimore's roster needs (★ = your targets). % = chance he's still on the board.</p>
    <div class="cand-grid">${cols}</div></div>`;
}

// ------------------------------------------------------------------ views: targets (wishlist)
function needLogin(what) {
  return `<div class="panel pad"><div class="empty"><b>Sign in to build ${what}</b>Every account keeps its own draft targets, notes and saved mocks.<br><br>
    <button class="btn primary" data-act="auth">Sign in / Create account</button></div></div>`;
}

const TARGET_SORTS = { mine: 'My order', rank: 'Overall rank', tier: 'Tier' };
function viewTargets() {
  const sort = TARGET_SORTS[S.ui.tsort] ? S.ui.tsort : 'mine';
  const head = `<div class="h-row"><h1>My <span>Targets</span></h1><div class="spacer"></div>
    ${S.user ? `<span class="note">${sort === 'mine' ? 'Your #1 is the player you like most, whatever his overall rank. Drag ⋮⋮, use ↑ ↓ ⤒, or type a number to move him.' : 'Viewing only. Switch to <b>My order</b> to rearrange.'}</span>` : ''}</div>`;
  if (!S.user) return head + needLogin('your target list');
  const next = nextRavensPick();
  const items = S.wishlist.map((w) => ({ ...w, p: S.pmap.get(w.id) })).filter((x) => x.p).map((x, i) => ({ ...x, my: i + 1 }));
  if (!items.length) {
    return head + `<div class="panel pad"><div class="empty"><b>No targets yet</b>Add players from the Big Board with ☆, or from any player card.<br><br>
      <a class="btn primary" href="#/prospects">Open Big Board</a></div></div>`;
  }
  const bestAvail = next && items.find((x) => !x.p.drafted && availability(x.p, next.overall).pct >= 50);
  const counts = TIERS.map((t) => `<span class="chip ${t === 'Must Have' ? 'gold' : ''}">${t.toUpperCase()} · ${items.filter((x) => x.tier === t).length}</span>`).join(' ');
  const shown = [...items];
  if (sort === 'rank') shown.sort((a, b) => (a.p.overallRank ?? 1e9) - (b.p.overallRank ?? 1e9));
  if (sort === 'tier') shown.sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || a.my - b.my);
  const mine = sort === 'mine';
  return head + `
    <div class="status-strip" style="grid-template-columns:1fr 1fr 1.4fr">
      <div class="panel stat"><label>On your board</label><div class="v">${items.length}</div><div class="s">${items.filter((x) => x.p.drafted).length} already drafted</div></div>
      <div class="panel stat"><label>Tiers</label><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${counts}</div></div>
      <div class="panel stat"><label>Your top realistic target at ${next ? '#' + next.overall : 'next pick'}</label>
        <div class="v gold" style="font-size:19px">${bestAvail ? h(bestAvail.p.name) : '—'}</div>
        <div class="s">${bestAvail ? `Your #${bestAvail.my} · ${h(bestAvail.p.pos)} · ${availability(bestAvail.p, next.overall).pct}% chance he's there` : 'Add more targets in range of the Ravens pick'}</div></div>
    </div>
    <div class="toolbar"><span class="muted" style="font-size:12px;letter-spacing:.08em">SORT BY</span>
      <div class="seg">${Object.entries(TARGET_SORTS).map(([k, label]) => `<button class="btn sm ${k === sort ? 'on' : ''}" data-act="tsort" data-k="${k}">${label}</button>`).join('')}</div>
    </div>
    <div class="tlist" id="tlist">
      ${shown.map((x) => {
        const av = availability(x.p, next?.overall);
        return `<div class="trow ${x.p.drafted ? 'gone' : ''}" ${mine ? `draggable="true" data-list="wish" data-idx="${x.my - 1}"` : ''}>
          <div class="handle" title="${mine ? 'Drag to reorder' : ''}">${mine ? '⋮⋮' : ''}</div>
          ${mine ? `<input class="rk rk-in" type="number" min="1" max="${items.length}" value="${x.my}" data-in="wishpos" data-id="${h(x.id)}" title="Your rank: type a number to move him" aria-label="Your rank for ${h(x.p.name)}">`
                 : `<div class="rk" title="Your rank">${x.my}</div>`}
          <div class="player" data-act="detail" data-id="${h(x.id)}">${hs(x.p)}<div><b>${h(x.p.name)}</b><small>${posTag(x.p.pos)} ${h(x.p.college)} · Overall #${x.p.overallRank ?? '—'}</small></div></div>
          <select class="input tier-${h(x.tier)}" data-in="tier" data-id="${h(x.id)}">${TIERS.map((t) => `<option ${t === x.tier ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <input class="input notes" placeholder="Scouting notes…" data-in="notes" data-id="${h(x.id)}" value="${h(x.notes)}">
          <div class="avail ${x.p.drafted ? 'lo' : av?.cls || ''}">${x.p.drafted ? `Taken #${x.p.drafted.overall} ${h(team(x.p.drafted.teamId).abbr)}` : av ? `${av.pct}% @ #${next.overall} · ${av.label}` : ''}</div>
          <div style="white-space:nowrap">
            ${mine ? `<button class="btn icon sm" data-act="wish-top" data-id="${h(x.id)}" title="Make him my #1">⤒</button>
            <button class="btn icon sm" data-act="wish-move" data-id="${h(x.id)}" data-d="-1" title="Move up">↑</button>
            <button class="btn icon sm" data-act="wish-move" data-id="${h(x.id)}" data-d="1" title="Move down">↓</button>` : ''}
            <button class="btn icon sm ${S.compare.includes(x.id) ? 'on' : ''}" data-act="toggle-cmp" data-id="${h(x.id)}" title="Compare">⇄</button>
            <button class="btn icon sm" data-act="toggle-wish" data-id="${h(x.id)}" title="Remove">✕</button>
          </div></div>`;
      }).join('')}
    </div>`;
}

// ------------------------------------------------------------------ views: compare
function viewCompare() {
  const ps = S.compare.map((id) => S.pmap.get(id)).filter(Boolean);
  const next = nextRavensPick();
  const q = S.ui.cmpQ.trim().toLowerCase();
  const matches = q ? S.prospects.filter((p) => !S.compare.includes(p.id) && `${p.name} ${p.college} ${p.pos}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const picker = `<div class="toolbar">
      <input class="input" style="width:300px" placeholder="Add a player to compare (max 4)…" data-in="cmpQ" value="${h(S.ui.cmpQ)}" ${ps.length >= 4 ? 'disabled' : ''}>
      ${ps.length ? '<button class="btn sm ghost" data-act="cmp-clear">Clear all</button>' : ''}
    </div>
    <div id="cmp-matches" class="toolbar">${matches.map((p) => `<button class="btn sm" data-act="toggle-cmp" data-id="${h(p.id)}">+ ${h(p.name)} <span class="muted">${h(p.pos)}</span></button>`).join('')}</div>`;
  const head = `<div class="h-row"><h1>Player <span>Comparison</span></h1></div>`;
  if (ps.length < 1) return head + picker + `<div class="panel pad"><div class="empty"><b>Pick players to compare</b>Use ⇄ on the Big Board or My Targets, or search above.</div></div>`;

  const n = ps.length;
  const metrics = [
    ['Overall rank', (p) => p.overallRank, 'low', (v) => (v ? `#${v}` : '—')],
    ['Position rank', (p) => p.posRank, 'low', (v, p) => (v ? `${p.pos}${v}` : '—')],
    ['ESPN rank', (p) => p.espnRank, 'low', (v) => (v ? `#${v}` : '—')],
    ['Height', (p) => p.heightIn, 'high', (v, p) => p.displayHeight || '—'],
    ['Weight', (p) => p.weight, 'high', (v) => (v ? `${v} lbs` : '—')],
    ['Ravens need @ pos', (p) => Math.round(needOf(p.pos) * 100), 'high', (v) => `${v}`],
    ['Ravens fit', (p) => fit(p), 'high', (v) => `${v}`],
    [next ? `Avail @ #${next.overall}` : 'Availability', (p) => availability(p, next?.overall)?.pct ?? null, 'high', (v) => (v == null ? '—' : `${v}%`)],
  ];
  const rows = metrics.map(([label, get, better, fmt]) => {
    const vals = ps.map(get);
    const nums = vals.filter((v) => v != null);
    const best = nums.length ? (better === 'low' ? Math.min(...nums) : Math.max(...nums)) : null;
    const max = Math.max(...nums, 1); const min = Math.min(...nums, 1);
    return `<div class="metric" style="--n:${n}"><label>${h(label)}</label>${ps.map((p, i) => {
      const v = vals[i];
      const w = v == null ? 0 : better === 'low' ? (min / v) * 100 : (v / max) * 100;
      return `<div class="cell ${v != null && v === best && n > 1 ? 'best' : ''}"><span class="val">${h(fmt(v, p))}</span><div class="bar ${v === best ? 'gold' : ''}"><i style="width:${Math.max(4, w)}%"></i></div></div>`;
    }).join('')}</div>`;
  }).join('');

  return head + picker + `
    <div class="cmp-grid" style="grid-template-columns:150px repeat(${n}, 1fr)">
      <div></div>
      ${ps.map((p) => `<div class="panel cmp-card">
        <button class="btn icon sm ghost x" data-act="toggle-cmp" data-id="${h(p.id)}" title="Remove">✕</button>
        ${hs(p, 'lg')}<h3>${h(p.name)}</h3><div>${posTag(p.pos)} <span class="muted">${h(p.college)}</span></div>
        <div style="margin-top:10px">${p.drafted ? `<span class="chip">#${p.drafted.overall} ${h(team(p.drafted.teamId).abbr)}</span>` : '<span class="chip live">AVAILABLE</span>'}</div>
        <div style="margin-top:10px"><button class="btn sm ${wishSet().has(p.id) ? 'on' : ''}" data-act="toggle-wish" data-id="${h(p.id)}">${wishSet().has(p.id) ? '★ Targeted' : '☆ Target'}</button></div>
      </div>`).join('')}
    </div>
    <div class="panel pad" style="margin-top:16px">${rows}
      <div class="metric" style="--n:${n};align-items:start"><label>Scouting report</label>${ps.map((p) => `<div class="cmp-analysis">${h(p.analysis || 'No report yet.')}</div>`).join('')}</div>
    </div>
    <p class="note">◆ marks the best value in each row. Availability is a model estimate from consensus rank vs. the Ravens' next slot.</p>`;
}

// ------------------------------------------------------------------ views: intel (needs + news)
// Need levels are relative to the biggest need, so the list always separates real priorities
// from positions that are set, whatever the absolute scores are this time of year.
const NEED_LEVELS = [
  { k: 'top', label: 'Top need', min: 0.85, desc: 'Biggest holes on the roster; prime targets early' },
  { k: 'high', label: 'High', min: 0.6, desc: 'Worth an early-to-mid pick' },
  { k: 'med', label: 'Moderate', min: 0.4, desc: 'Add depth or a future starter' },
  { k: 'low', label: 'Low', min: 0, desc: 'In good shape; only for great value' },
];
function needLevels(ranked) {
  const max = Math.max(...ranked.map((r) => r.score), 0.05);
  const fn = (r) => NEED_LEVELS.find((l) => r.score / max >= l.min);
  fn.max = max;
  return fn;
}

function viewIntel() {
  const nd = S.needs;
  const head = `<div class="h-row"><h1>Ravens <span>Needs &amp; Draft Intel</span></h1></div>`;
  if (!nd) return head + loader();
  const ranked = POSITIONS.map((pos) => ({ pos, score: nd.blended[pos], cur: nd.curated.find((c) => c.pos === pos), ros: nd.roster[pos] }))
    .sort((a, b) => b.score - a.score || POSITIONS.indexOf(a.pos) - POSITIONS.indexOf(b.pos));
  const level = needLevels(ranked);
  const needsPanel = S.ui.editNeeds ? `
    <form id="needs-form">${nd.curated.slice().sort((a, b) => POSITIONS.indexOf(a.pos) - POSITIONS.indexOf(b.pos)).map((c) => `
      <div class="need-edit">${posTag(c.pos)}
        <select class="input" name="p-${c.pos}">${[0, 5, 4, 3, 2, 1].map((v) => `<option value="${v}" ${v === c.priority ? 'selected' : ''}>${v ? `${v} ${['', 'Luxury', 'Depth', 'Moderate', 'High', 'Critical'][v]}` : 'Auto (roster data)'}</option>`).join('')}</select>
        <input class="input" name="n-${c.pos}" value="${h(c.note)}" maxlength="400" placeholder="Optional note"></div>`).join('')}
      <div style="display:flex;gap:10px;margin-top:12px"><button class="btn primary" data-act="save-needs">Save needs board</button><button class="btn ghost" type="button" data-act="edit-needs">Cancel</button></div>
    </form>`
    : `<div class="need-legend">${NEED_LEVELS.map((l) => `<span class="nl nl-${l.k}">${l.label}</span>`).join('')}<span class="note">compared with the other positions</span></div>` + ranked.map((r, i) => {
      const pct = Math.round(r.score * 100);
      const lv = level(r);
      const prevLv = i ? level(ranked[i - 1]) : null;
      const best = S.prospects.filter((p) => !p.drafted && group(p.pos) === r.pos).slice(0, 3);
      return `${lv !== prevLv ? `<div class="need-tier nl-${lv.k}">${lv.label}<span>${lv.desc}</span></div>` : ''}<div class="need need-${lv.k}">
        <div class="need-rank">#${i + 1}</div>${posTag(r.pos)}
        <div><div class="need-head"><span class="nl nl-${lv.k}">${lv.label}</span><span class="mono muted">need score ${pct}/100</span></div>
          <div class="bar nlbar-${lv.k}" style="height:8px"><i style="width:${Math.max(4, Math.round((r.score / level.max) * 100))}%"></i></div>
          ${r.cur?.priority ? `<div class="meta"><span class="chip gold" style="padding:0 6px;font-size:10px">ADMIN PRIORITY ${r.cur.priority}/5</span> ${h(r.cur.note)}</div>` : ''}
          <div class="meta mono" style="font-size:11.5px">ROSTER: ${h(r.ros?.reason || '—')}${r.ros?.count != null ? ` · ${r.ros.count} active${r.ros.pooled ? ' (EDGE/LB pooled)' : ''}` : ''}</div>
          ${r.ros?.players?.length ? `<div class="meta">${r.ros.players.filter((x) => !x.injured).slice(0, 6).map((x) => `${h(x.name)} <span class="mono">${x.age ?? ''}</span>`).join(' · ')}${r.ros.players.some((x) => x.injured) ? ` · <span style="color:var(--bad)">IR/out: ${r.ros.players.filter((x) => x.injured).map((x) => h(x.name)).join(', ')}</span>` : ''}</div>` : ''}
          ${best.length && (lv.k === 'top' || lv.k === 'high') ? `<div class="meta">Top available: ${best.map((p) => `<a data-act="detail" data-id="${h(p.id)}" style="cursor:pointer">${h(p.name)}</a> <span class="mono">(#${p.overallRank ?? '—'})</span>`).join(', ')}</div>` : ''}
        </div></div>`;
    }).join('');

  const tabs = [['all', 'All'], ['ravens', 'Ravens'], ['draft', 'Draft']];
  const stories = S.news.filter((n) => S.ui.newsTab === 'all' || n.tags.includes(S.ui.newsTab)).slice(0, 30);
  return head + `<div class="grid-half">
    <div class="panel pad">
      <h2 class="sec">Positional needs</h2>
      <div class="toolbar"><span class="note">Scored from the live Ravens roster on ESPN: depth vs. a 53-man target, age, IR/out, and 30+ veterans. Re-syncs every 12h.${nd.curated.some((c) => c.priority > 0) ? ' Positions with an admin priority blend it in at 65%.' : ''}</span>
        ${S.user?.isAdmin && !S.ui.editNeeds ? '<button class="btn sm" data-act="edit-needs">Edit priorities</button>' : ''}</div>
      ${needsPanel}
      ${nd.curated.some((c) => c.updatedBy) ? `<p class="note">Last edited by ${h(nd.curated.filter((c) => c.updatedBy).sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1))[0].updatedBy)}</p>` : ''}
    </div>
    <div class="panel pad">
      <h2 class="sec">News wire</h2>
      <div class="toolbar"><div class="seg">${tabs.map(([k, l]) => `<button class="${S.ui.newsTab === k ? 'on' : ''}" data-act="news-tab" data-k="${k}">${l}</button>`).join('')}</div>
        <span class="note">Auto-refreshes every 5 min · ${timeAgo(S.st?.sync?.news)}</span></div>
      <div class="news">${stories.map((n) => `
        <a class="story" href="${h(n.url)}" target="_blank" rel="noopener">
          ${n.image ? `<img src="${h(n.image)}" alt="" loading="lazy">` : '<img alt="">'}
          <div><h4>${h(n.headline)}</h4><p>${h(n.description)}</p>
          <div class="when">${n.tags.map((t) => `<span class="chip ${t === 'draft' ? 'gold' : ''}" style="padding:0 7px;font-size:10px">${t.toUpperCase()}</span>`).join('')} ${timeAgo(n.published)}</div></div>
        </a>`).join('') || '<div class="empty">No stories in this feed right now — it refreshes automatically.</div>'}</div>
    </div></div>`;
}

// ------------------------------------------------------------------ views: mock lab
function viewMock() {
  const m = S.ui.mock;
  const maxRounds = Math.max(1, Math.min(7, Math.floor((S.st?.prospectCount || 32) / 32)));
  const r = m.result;
  const head = `<div class="h-row"><h1>Mock <span>Draft Lab</span></h1><div class="spacer"></div>
    <span class="note">Uses the ${{ official: 'official', mixed: 'official (where published) and projected' }[S.st?.orderSource] || 'projected'} order, ESPN rankings and every team's roster needs${S.st?.order?.some((p) => p.athlete) ? '; real picks stay locked in' : ''}.</span></div>`;
  const ctrl = `<div class="panel pad" style="margin-bottom:18px"><div class="mock-ctrl">
      <div class="field"><label>Rounds</label><select class="input" data-in="m-rounds">${[...Array(maxRounds)].map((_, i) => `<option value="${i + 1}" ${m.rounds === i + 1 ? 'selected' : ''}>${i + 1} round${i ? 's' : ''}</option>`).join('')}</select></div>
      <div class="field"><label>Chaos · ${m.randomness}%</label><input type="range" min="0" max="100" value="${m.randomness}" data-in="m-rand"></div>
      <div class="field"><label>Ravens picks</label><select class="input" data-in="m-mode">
        <option value="auto" ${m.mode === 'auto' ? 'selected' : ''}>Auto: best fit (BPA + need)</option>
        <option value="wishlist" ${m.mode === 'wishlist' ? 'selected' : ''} ${S.user ? '' : 'disabled'}>From my targets list${S.user ? '' : ' (sign in)'}</option>
        <option value="user" ${m.mode === 'user' ? 'selected' : ''}>I make the Ravens picks</option></select></div>
      <div class="field"><label>Rankings used</label>${sourcePicker('style="width:100%"')}</div>
      <button class="btn primary" data-act="mock-run" ${m.busy ? 'disabled' : ''}>${m.busy ? 'Simulating…' : '▶ Run mock'}</button>
    </div>${maxRounds < 7 ? `<p class="note" style="margin:10px 0 0">ESPN currently ranks ${S.st?.prospectCount} prospects, enough for ${maxRounds} round${maxRounds > 1 ? 's' : ''}; more rounds unlock as the big board grows.</p>` : ''}</div>`;

  let body = '';
  if (r?.paused) {
    const at = r.at;
    body = `<div class="panel pad otc-panel" style="margin-bottom:18px">
      <h2 class="sec">Ravens on the clock · #${at.overall} (R${at.round}.${at.pick})</h2>
      ${r.missed ? `<p class="chip bad" style="margin-bottom:8px">${h(r.missed)} came off the board before this pick (the live draft moved) — choose again.</p>` : ''}
      <p class="note">Sorted by fit for Baltimore. ★ = on your targets list.</p>
      <div class="tbl-wrap" style="max-height:420px"><table class="tbl"><thead><tr><th class="num">Rk</th><th>Player</th><th>Pos</th><th>Fit</th><th></th></tr></thead><tbody>
      ${r.available.map((p) => `<tr><td class="num">${p.overallRank ?? '—'}</td>
        <td><div class="player" data-act="detail" data-id="${h(p.id)}">${hs(p)}<div><b>${wishSet().has(p.id) ? '<span class="gold">★</span> ' : ''}${h(p.name)}</b><small>${h(p.college)}</small></div></div></td>
        <td>${posTag(p.pos)}</td><td class="mono">${fit(p)}</td>
        <td><button class="btn sm gold" data-act="mock-pick" data-id="${h(p.id)}" data-o="${at.overall}">Draft</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
  }
  if (r?.picks?.length) {
    const rav = r.picks.filter((p) => p.teamId === RAV());
    if (!r.paused) {
      body += `<div class="panel pad" style="margin-bottom:18px"><div class="haul">
        <div class="grade">${h(r.grade || '—')}<small>RAVENS GRADE</small></div>
        <div><h2 class="sec">Ravens haul</h2><div class="haul-list">${rav.map((p) => `<div class="haul-pick" data-act="detail" data-id="${h(p.prospect.id)}" style="cursor:pointer">
          <small>#${p.overall} · R${p.round}</small><b>${h(p.prospect.name)}</b>${posTag(p.prospect.pos)} <span class="muted">${h(p.prospect.college)}</span></div>`).join('')}</div>
          <div class="toolbar" style="margin:14px 0 0">
            ${S.user ? `<input class="input" id="mock-name" placeholder="Name this mock…" style="width:240px" value="${h(m.name || '')}"><button class="btn gold" data-act="mock-save">Save mock</button>` : '<span class="note"><a data-act="auth" style="cursor:pointer">Sign in</a> to save mocks.</span>'}
          </div></div></div></div>`;
    }
    const byRound = {};
    for (const p of r.picks) (byRound[p.round] ??= []).push(p);
    body += Object.entries(byRound).map(([rd, list]) => `
      <div class="panel plain tbl-wrap" style="margin-bottom:16px"><table class="tbl">
        <thead><tr><th colspan="7" style="color:var(--neon)">ROUND ${rd}</th></tr><tr><th class="num">Pick</th><th>Team</th><th>Player</th><th>Pos</th><th class="num">Rank</th><th class="num">Value</th><th>Why</th></tr></thead><tbody>
        ${list.map((p) => { const t = team(p.teamId); const v = p.reach == null ? null : -p.reach; return `<tr class="${p.teamId === RAV() ? 'rav' : ''}">
          <td class="num"><b>${p.overall}</b></td>
          <td><span style="display:flex;align-items:center;gap:8px"><img src="${h(t.logo)}" width="24" height="24" alt="">${h(t.abbr)}</span></td>
          <td><div class="player" data-act="detail" data-id="${h(p.prospect.id)}"><div><b>${h(p.prospect.name)}</b><small>${h(p.prospect.college)}</small></div></div></td>
          <td>${posTag(p.prospect.pos)}</td><td class="num">${p.prospect.overallRank ?? '—'}</td>
          <td class="num">${p.real ? '<span class="chip live">REAL</span>' : v == null ? '' : `<span class="reach ${v > 0 ? 'v' : v < -6 ? 'r' : ''}">${v > 0 ? '+' : ''}${v}</span>`}</td>
          <td class="muted">${h(p.why || '')}</td></tr>`; }).join('')}</tbody></table></div>`).join('');
  } else if (!r) {
    body = `<div class="panel pad"><div class="empty"><b>Ready to simulate</b>Set your options and hit Run. Each run is different — crank up Chaos for wilder boards.</div></div>`;
  }

  const saved = S.user ? `<div class="panel pad" style="margin-top:18px"><h2 class="sec">Saved mocks</h2>
    ${S.mocks.length ? S.mocks.map((x) => `<div style="display:flex;align-items:center;gap:12px;padding:9px 0;border-bottom:1px solid rgba(42,35,86,.6)">
      <b style="min-width:180px">${h(x.name)}</b><span class="chip gold">${h(x.data.grade || '—')}</span>
      <span class="muted" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${(x.data.picks || []).filter((p) => p.teamId === RAV()).map((p) => `#${p.overall} ${h(p.prospect.name)}`).join(' · ')}</span>
      <span class="note mono">${h(x.createdAt?.slice(0, 10))}</span>
      <button class="btn sm" data-act="mock-load" data-id="${x.id}">Open</button>
      <button class="btn sm ghost" data-act="mock-del" data-id="${x.id}">Delete</button></div>`).join('') : '<div class="note">No saved mocks yet.</div>'}</div>` : '';
  return head + ctrl + body + saved;
}

// ------------------------------------------------------------------ detail modal
function showDetail(id) {
  const p = S.pmap.get(id) || (() => {
    const pk = S.st.order.find((x) => x.athlete?.id === id);
    return pk && { id, name: pk.athlete.name, pos: pk.athlete.pos, college: pk.athlete.college, headshot: pk.athlete.headshot,
      displayHeight: pk.athlete.height, weight: parseInt(pk.athlete.weight, 10) || null, overallRank: pk.athlete.overallRank,
      posRank: pk.athlete.posRank, grade: pk.athlete.grade, link: pk.athlete.link, drafted: { overall: pk.overall, teamId: pk.teamId } };
  })();
  if (!p) return;
  const next = nextRavensPick();
  const av = availability(p, next?.overall);
  const inWish = wishSet().has(p.id);
  modal(`<div class="detail-head">${hs(p, 'lg')}<div>
      <h2>${h(p.name)}</h2><div style="margin-top:6px">${posTag(p.pos)} <span class="muted">${h(p.college)}</span></div>
      <div style="margin-top:8px">${p.drafted ? `<span class="chip ${p.drafted.teamId === RAV() ? 'gold' : ''}">Drafted #${p.drafted.overall} by ${h(team(p.drafted.teamId).displayName || team(p.drafted.teamId).abbr)}</span>` : '<span class="chip live">AVAILABLE</span>'}</div>
    </div></div>
    <div class="kv">
      <div><label>Overall rk</label><span>${p.overallRank ? '#' + p.overallRank : '—'}</span></div>
      <div><label>Pos rk</label><span>${p.posRank ? p.pos + p.posRank : '—'}</span></div>
      <div><label>ESPN rk / grade</label><span>${p.espnRank ? '#' + p.espnRank : '—'}${p.grade ? ' · ' + p.grade : ''}</span></div>
      <div><label>Ht / Wt</label><span>${h(p.displayHeight || '—')} · ${p.weight ?? '—'}</span></div>
      <div><label>Ravens fit</label><span class="gold">${fit(p)}</span></div>
      <div><label>Team need</label><span>${Math.round(needOf(p.pos) * 100)}</span></div>
      <div style="grid-column:span 2"><label>${next ? `Avail @ BAL #${next.overall}` : 'Availability'}</label><span class="avail ${av?.cls || ''}" style="font-size:16px">${av ? `${av.pct}% · ${av.label}` : '—'}</span></div>
    </div>
    ${p.analysis ? `<h2 class="sec">Scouting report</h2><p class="cmp-analysis">${h(p.analysis)}</p>` : ''}
    <div class="toolbar" style="margin:16px 0 0">
      ${S.pmap.has(p.id) ? `<button class="btn ${inWish ? 'on' : 'primary'}" data-act="toggle-wish" data-id="${h(p.id)}">${inWish ? '★ On my targets' : '☆ Add to my targets'}</button>
      <button class="btn ${S.compare.includes(p.id) ? 'on' : ''}" data-act="toggle-cmp" data-id="${h(p.id)}">⇄ ${S.compare.includes(p.id) ? 'In compare' : 'Compare'}</button>` : ''}
      ${p.link ? `<a class="btn ghost" href="${h(p.link)}" target="_blank" rel="noopener">ESPN profile ↗</a>` : ''}
    </div>`);
}

function showAuth(mode = 'login') {
  modal(`<div class="auth"><img src="/logo.svg" width="72" height="72" alt="">
    <h2>${mode === 'login' ? 'WELCOME BACK' : 'JOIN THE FLOCK'}</h2>
    <p class="note" style="text-align:center">${mode === 'login' ? 'Sign in to your draft room.' : 'Create an account to build your own targets and mocks.'}</p>
    <form id="auth-form" data-mode="${mode}">
      <input class="input" name="username" placeholder="Username" autocomplete="username" required minlength="3" maxlength="24">
      <input class="input" name="password" type="password" placeholder="Password (8+ characters)" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required minlength="8">
      <div class="err" id="auth-err"></div>
      <button class="btn primary" type="submit">${mode === 'login' ? 'Sign in' : 'Create account'}</button>
      <button class="btn ghost" type="button" data-act="auth" data-mode="${mode === 'login' ? 'register' : 'login'}">${mode === 'login' ? 'New here? Create an account' : 'Have an account? Sign in'}</button>
    </form></div>`, 'sm');
  setTimeout(() => $('#auth-form input')?.focus(), 30);
}

// ------------------------------------------------------------------ views: my rankings
const curBoard = () => S.boards.find((b) => b.id === S.ui.boardId) || S.boards[0] || null;
let boardTimer;
function saveBoard(b) {
  applyRanking();
  clearTimeout(boardTimer);
  boardTimer = setTimeout(async () => {
    try { const r = await api(`/api/boards/${b.id}`, { method: 'PUT', body: { name: b.name, items: b.items } }); Object.assign(b, r); }
    catch (e) { toast('ERROR', h(e.message)); }
  }, 400);
}
const rawById = (id) => S.raw.find((p) => p.id === id);

function viewRankings() {
  const head = `<div class="h-row"><h1>My <span>Rankings</span></h1><div class="spacer"></div>
    <span class="note">Build your own big board, or paste one from any analyst. Pick it in the RANKINGS menu to drive the whole app.</span></div>`;
  const sources = Object.entries(S.st?.rankSources || {});
  const srcPanel = `<div class="panel pad" style="margin-bottom:18px"><h2 class="sec">Where the rankings come from</h2>
    <div class="src-grid">${sources.map(([id, x]) => `<a class="src-card ${activeSource().id === id ? 'on' : ''}" href="${h(x.url)}" target="_blank" rel="noopener">
      <b>${h(x.label)}</b><span>${x.count} players ranked</span></a>`).join('')}
      <div class="src-card muted"><b>Mel Kiper, Todd McShay, PFF, The Athletic…</b><span>Not published as open data. Paste their list below with “Import a list”.</span></div></div>
    <p class="note" style="margin:10px 0 0">Records, standings, schedules, rosters, news and live picks come from ESPN. Everything refreshes automatically.</p></div>`;
  if (!S.user) return head + srcPanel + needLogin('your own rankings');
  const b = curBoard();
  const list = `<div class="panel pad">
    <h2 class="sec">My boards</h2>
    ${S.boards.map((x) => `<button class="btn ${b && x.id === b.id ? 'on' : 'ghost'}" style="width:100%;justify-content:space-between;margin-bottom:6px" data-act="board-open" data-id="${x.id}"><span>★ ${h(x.name)}</span><span class="muted mono">${x.items.length}</span></button>`).join('') || '<p class="note">No boards yet.</p>'}
    <h2 class="sec" style="margin-top:18px">New board</h2>
    <div class="field"><label>Name</label><input class="input" id="nb-name" placeholder="e.g. My Top 50" style="width:100%"></div>
    <div class="field" style="margin-top:10px"><label>Start from</label><select class="input" id="nb-start" style="width:100%">
      <option value="">Blank — I'll add players</option>${sources.map(([id, x]) => `<option value="${id}">${h(x.label)}'s top players</option>`).join('')}</select></div>
    <div class="field" style="margin-top:10px"><label>How many</label><select class="input" id="nb-n" style="width:100%">${[25, 50, 100, 200].map((n) => `<option ${n === 50 ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <button class="btn primary" style="width:100%;margin-top:12px" data-act="board-create">Create board</button>
  </div>`;
  let main = `<div class="panel pad"><div class="empty"><b>Make your first board</b>Start blank, or copy a published top 50 and rearrange it to your taste.</div></div>`;
  if (b) {
    const using = activeSource().id === `board:${b.id}`;
    main = `<div class="panel pad">
      <div class="toolbar">
        <input class="input" style="flex:1;min-width:180px;font-weight:700" data-in="board-name" value="${h(b.name)}" maxlength="60">
        <button class="btn ${using ? 'on' : 'gold'}" data-act="board-use">${using ? '✓ Driving the app' : 'Use this ranking'}</button>
        <button class="btn ghost" data-act="board-del">Delete</button>
      </div>
      <div class="grid-half" style="gap:14px;margin-bottom:14px">
        <div><label class="mini">Add a player</label>
          <input class="input" style="width:100%;margin-top:6px" placeholder="Search name or school…" data-in="board-q">
          <div id="board-matches" class="toolbar" style="margin-top:8px"></div></div>
        <div><label class="mini">Import a list (paste from Kiper or anyone — one player per line)</label>
          <textarea class="input" id="board-import" rows="3" style="width:100%;margin-top:6px" placeholder="1. Jeremiah Smith, WR, Ohio State&#10;2. Colin Simmons, EDGE, Texas"></textarea>
          <button class="btn sm" style="margin-top:6px" data-act="board-import">Match &amp; add</button> <span id="import-result" class="note"></span></div>
      </div>
      ${b.items.length ? `<div class="tlist">${b.items.map((id, i) => { const p = rawById(id); if (!p) return ''; return `
        <div class="trow brow" draggable="true" data-list="board" data-idx="${i}">
          <div class="handle" title="Drag to reorder">⋮⋮</div><div class="rk">${i + 1}</div>
          <div class="player" data-act="detail" data-id="${h(p.id)}">${hs(p)}<div><b>${h(p.name)}</b><small>${posTag(p.pos)} ${h(p.college)}</small></div></div>
          <div class="rchips">${rankChips(p)}</div>
          <div style="white-space:nowrap">
            <button class="btn icon sm" data-act="board-move" data-i="${i}" data-d="-1" title="Move up">↑</button>
            <button class="btn icon sm" data-act="board-move" data-i="${i}" data-d="1" title="Move down">↓</button>
            <button class="btn icon sm" data-act="board-rm" data-i="${i}" title="Remove">✕</button></div>
        </div>`; }).join('')}</div>` : '<div class="empty"><b>Empty board</b>Search above or paste a list to add players.</div>'}
    </div>`;
  }
  return head + srcPanel + `<div class="rank-layout">${list}${main}</div>`;
}

function parseImport(text) {
  const byName = new Map(S.raw.map((p) => [normName(p.name), p]));
  const matched = []; const missed = [];
  for (let line of text.split(/\n/)) {
    line = line.replace(/^\s*(#?\d+[.):-]?|[-*•])\s*/, '').trim();
    if (!line) continue;
    const parts = [line, line.split(/\s[-–—|]\s|,|\(|\t/)[0], line.split(/\s+/).slice(0, 2).join(' '), line.split(/\s+/).slice(0, 3).join(' ')];
    const p = parts.map((x) => byName.get(normName(x))).find(Boolean);
    if (p) matched.push(p.id); else missed.push(line);
  }
  return { matched, missed };
}

Object.assign(actionsExtra, {
  'board-open': (el) => { S.ui.boardId = Number(el.dataset.id); render(true); },
  'board-create': async () => {
    const name = $('#nb-name').value.trim() || 'My rankings';
    const src = $('#nb-start').value; const n = Number($('#nb-n').value);
    const items = src ? rerank(S.raw, src).filter((p) => p.sourceRank).slice(0, n).map((p) => p.id) : [];
    try {
      const b = await api('/api/boards', { method: 'POST', body: { name, items } });
      S.boards.push(b); S.ui.boardId = b.id; render(true); toast('BOARD CREATED', h(name), '', 2500);
    } catch (e) { toast('ERROR', h(e.message)); }
  },
  'board-use': () => {
    const b = curBoard(); S.rankSource = `board:${b.id}`; store.set('nv-rank-source', S.rankSource);
    applyRanking(); render(true); toast('RANKINGS', `Your board <b style="all:unset;font-weight:700">${h(b.name)}</b> now drives the app.`, '', 3000);
  },
  'board-del': async () => {
    const b = curBoard();
    if (!confirm(`Delete "${b.name}"? This can't be undone.`)) return;
    await api(`/api/boards/${b.id}`, { method: 'DELETE' });
    S.boards = S.boards.filter((x) => x.id !== b.id); S.ui.boardId = null;
    if (S.rankSource === `board:${b.id}`) { S.rankSource = 'drafttek'; store.set('nv-rank-source', S.rankSource); }
    applyRanking(); render(true);
  },
  'board-add': (el) => {
    const b = curBoard(); if (!b.items.includes(el.dataset.id)) b.items.push(el.dataset.id);
    saveBoard(b); render(true); setTimeout(() => $('[data-in="board-q"]')?.focus(), 0);
  },
  'board-move': (el) => {
    const b = curBoard(); const i = Number(el.dataset.i); const j = i + Number(el.dataset.d);
    if (j < 0 || j >= b.items.length) return;
    [b.items[i], b.items[j]] = [b.items[j], b.items[i]]; saveBoard(b); render(true);
  },
  'board-rm': (el) => { const b = curBoard(); b.items.splice(Number(el.dataset.i), 1); saveBoard(b); render(true); },
  'board-import': () => {
    const b = curBoard(); const { matched, missed } = parseImport($('#board-import').value);
    const added = matched.filter((id) => !b.items.includes(id));
    b.items.push(...added); saveBoard(b); render(true);
    $('#import-result').innerHTML = `Added ${added.length}${matched.length > added.length ? ` (${matched.length - added.length} already on board)` : ''}.${missed.length ? ` <span style="color:var(--warn)">Couldn't find: ${missed.slice(0, 8).map(h).join(', ')}${missed.length > 8 ? '…' : ''}</span>` : ''}`;
  },
});

// ------------------------------------------------------------------ routing / render
const VIEWS = { board: viewBoard, prospects: viewProspects, rankings: viewRankings, targets: viewTargets, compare: viewCompare, intel: viewIntel, mock: viewMock };
const currentRoute = () => { const r = location.hash.replace(/^#\/?/, '').split('?')[0]; return VIEWS[r] ? r : 'board'; };
let pendingRender = false;

function render(force = false) {
  const active = document.activeElement;
  // Don't yank the DOM out from under someone typing; re-render once they leave the field.
  if (!force && active && $('#view').contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName) && active.type !== 'checkbox' && active.type !== 'range') {
    pendingRender = true; renderChrome(); return;
  }
  pendingRender = false;
  const y = window.scrollY;
  $('#view').innerHTML = VIEWS[currentRoute()]();
  renderChrome();
  window.scrollTo(0, y);
}
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !$('#view').contains(document.activeElement)) render(); }, 50));
window.addEventListener('hashchange', () => { render(true); window.scrollTo(0, 0); });

// ------------------------------------------------------------------ actions
/** Puts a target at position `to` (0-based) among the visible targets and saves. */
async function moveWish(id, to) {
  const visible = S.wishlist.filter((w) => S.pmap.has(w.id));
  const from = visible.findIndex((w) => w.id === id);
  if (from < 0) return;
  to = Math.max(0, Math.min(visible.length - 1, to));
  const [moved] = visible.splice(from, 1); visible.splice(to, 0, moved);
  S.wishlist = [...visible, ...S.wishlist.filter((w) => !S.pmap.has(w.id))];
  render(true); await saveWishlist();
}

async function saveWishlist() {
  try { S.wishlist = await api('/api/wishlist', { method: 'PUT', body: { items: S.wishlist } }); }
  catch (e) { toast('ERROR', h(e.message)); }
}

async function runMock(keepSeed = false) {
  const m = S.ui.mock;
  if (!keepSeed) { m.seed = Math.floor(Math.random() * 2 ** 31); m.userPicks = {}; }
  m.busy = true; render(true);
  try {
    m.result = await api('/api/mock/run', { method: 'POST', body: { rounds: m.rounds, randomness: m.randomness / 100, ravensMode: m.mode, seed: m.seed, userPicks: m.userPicks, rankSource: activeSource().id } });
  } catch (e) { toast('MOCK FAILED', h(e.message)); }
  m.busy = false; render(true);
}

const actions = {
  'close-modal': (el, e) => { if (e.target === el || el.classList.contains('close') || el.dataset.act === 'close-modal' && !e.target.closest('[data-stop]')) closeModal(); },
  auth: (el) => showAuth(el.dataset.mode || 'login'),
  logout: async () => { await api('/api/auth/logout', { method: 'POST' }); S.user = null; S.wishlist = []; S.mocks = []; S.boards = []; applyRanking(); render(true); toast('SIGNED OUT', 'See you on draft night.'); },
  detail: (el) => showDetail(el.dataset.id),
  round: (el) => { S.ui.round = el.dataset.r === 'all' ? 'all' : Number(el.dataset.r); render(true); },
  'ravens-only': () => { S.ui.ravensOnly = !S.ui.ravensOnly; render(true); },
  pos: (el) => { S.ui.pos = el.dataset.pos; S.ui.limit = 150; render(true); },
  more: () => { S.ui.limit += 150; $('#ptable').innerHTML = prospectTable(); },
  'all-rows': () => { S.ui.limit = 1e4; $('#ptable').innerHTML = prospectTable(); },
  sort: (el) => { const k = el.dataset.k; S.ui.dir = S.ui.sort === k ? -S.ui.dir : 1; S.ui.sort = k; $('#ptable').innerHTML = prospectTable(); },
  'toggle-wish': async (el) => {
    if (!S.user) return showAuth('login');
    const id = el.dataset.id;
    const i = S.wishlist.findIndex((w) => w.id === id);
    if (i >= 0) S.wishlist.splice(i, 1); else S.wishlist.push({ id, tier: 'Target', notes: '' });
    toast(i >= 0 ? 'REMOVED' : 'TARGET ADDED', h(S.pmap.get(id)?.name || ''), '', 2500);
    await saveWishlist();
    if ($('#modal-root').innerHTML) showDetail(id);
    render(true);
  },
  'toggle-cmp': (el) => {
    const id = el.dataset.id;
    const i = S.compare.indexOf(id);
    if (i >= 0) S.compare.splice(i, 1);
    else if (S.compare.length >= 4) return toast('COMPARE FULL', 'Remove a player first (max 4).');
    else S.compare.push(id);
    store.set('nv-compare', S.compare);
    if (currentRoute() === 'compare') S.ui.cmpQ = '';
    if ($('#modal-root').innerHTML) showDetail(id);
    render(true);
  },
  'cmp-clear': () => { S.compare = []; store.set('nv-compare', []); render(true); },
  'wish-move': async (el) => {
    const i = S.wishlist.findIndex((w) => w.id === el.dataset.id);
    const j = i + Number(el.dataset.d);
    if (i < 0 || j < 0 || j >= S.wishlist.length) return;
    [S.wishlist[i], S.wishlist[j]] = [S.wishlist[j], S.wishlist[i]];
    render(true); await saveWishlist();
  },
  tsort: (el) => { S.ui.tsort = el.dataset.k; store.set('nv-target-sort', S.ui.tsort); render(true); },
  'wish-top': async (el) => { await moveWish(el.dataset.id, 0); toast('MY #1', h(S.pmap.get(el.dataset.id)?.name || ''), '', 2000); },
  'news-tab': (el) => { S.ui.newsTab = el.dataset.k; render(true); },
  'edit-needs': () => { S.ui.editNeeds = !S.ui.editNeeds; render(true); },
  'save-needs': async (el, e) => {
    e.preventDefault();
    const f = new FormData($('#needs-form'));
    const needs = POSITIONS.map((pos) => ({ pos, priority: Number(f.get(`p-${pos}`)), note: f.get(`n-${pos}`) }));
    try { await api('/api/needs', { method: 'PUT', body: { needs } }); await load.needs(); S.ui.editNeeds = false; render(true); toast('SAVED', 'Ravens needs board updated for everyone.'); }
    catch (err) { toast('ERROR', h(err.message)); }
  },
  'mock-run': () => runMock(false),
  'mock-pick': (el) => { S.ui.mock.userPicks[el.dataset.o] = el.dataset.id; runMock(true); },
  'mock-save': async () => {
    const r = S.ui.mock.result;
    const name = $('#mock-name')?.value.trim() || `Mock ${new Date().toLocaleString()}`;
    try {
      await api('/api/mocks', { method: 'POST', body: { name, data: { grade: r.grade, picks: r.picks, settings: { rounds: S.ui.mock.rounds, randomness: S.ui.mock.randomness, mode: S.ui.mock.mode } } } });
      await load.mocks(); render(true); toast('MOCK SAVED', h(name));
    } catch (e) { toast('ERROR', h(e.message)); }
  },
  'mock-load': (el) => {
    const x = S.mocks.find((m) => String(m.id) === el.dataset.id);
    if (!x) return;
    S.ui.mock.result = { paused: false, picks: x.data.picks, grade: x.data.grade };
    S.ui.mock.name = x.name;
    render(true); window.scrollTo(0, 0);
  },
  'mock-del': async (el) => { await api(`/api/mocks/${el.dataset.id}`, { method: 'DELETE' }); await load.mocks(); render(true); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'close-modal') { if (e.target.closest('[data-stop]') && !e.target.closest('.close')) return; return closeModal(); }
  e.preventDefault();
  (actions[el.dataset.act] || actionsExtra[el.dataset.act])?.(el, e);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

let notesTimer;
document.addEventListener('input', (e) => {
  const k = e.target.dataset?.in;
  if (!k) return;
  const v = e.target.value;
  if (k === 'q') { S.ui.q = v; $('#ptable').innerHTML = prospectTable(); }
  if (k === 'cmpQ') {
    S.ui.cmpQ = v;
    const q = v.trim().toLowerCase();
    const matches = q ? S.prospects.filter((p) => !S.compare.includes(p.id) && `${p.name} ${p.college} ${p.pos}`.toLowerCase().includes(q)).slice(0, 8) : [];
    $('#cmp-matches').innerHTML = matches.map((p) => `<button class="btn sm" data-act="toggle-cmp" data-id="${h(p.id)}">+ ${h(p.name)} <span class="muted">${h(p.pos)}</span></button>`).join('');
  }
  if (k === 'notes') {
    const w = S.wishlist.find((x) => x.id === e.target.dataset.id);
    if (w) { w.notes = v; clearTimeout(notesTimer); notesTimer = setTimeout(saveWishlist, 600); }
  }
  if (k === 'board-name') { const b = curBoard(); if (b) { b.name = v.slice(0, 60); saveBoard(b); } }
  if (k === 'board-q') {
    const b = curBoard(); const q = v.trim().toLowerCase();
    const m = q ? S.prospects.filter((p) => !b.items.includes(p.id) && `${p.name} ${p.college}`.toLowerCase().includes(q)).slice(0, 8) : [];
    $('#board-matches').innerHTML = m.map((p) => `<button class="btn sm" data-act="board-add" data-id="${h(p.id)}">+ ${h(p.name)} <span class="muted">${h(p.pos)}</span></button>`).join('');
  }
  if (k === 'm-rand') { S.ui.mock.randomness = Number(v); e.target.closest('.field').querySelector('label').textContent = `Chaos · ${v}%`; }
});
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.in;
  if (k === 'hideGone') { S.ui.hideGone = e.target.checked; $('#ptable').innerHTML = prospectTable(); }
  if (k === 'tier') { const w = S.wishlist.find((x) => x.id === e.target.dataset.id); if (w) { w.tier = e.target.value; e.target.className = `input tier-${w.tier}`; saveWishlist(); } }
  if (k === 'wishpos') { const n = Math.round(Number(e.target.value)); if (n >= 1) moveWish(e.target.dataset.id, n - 1); else render(true); }
  if (k === 'm-rounds') S.ui.mock.rounds = Number(e.target.value);
  if (k === 'm-mode') S.ui.mock.mode = e.target.value;
  if (k === 'rank-source') {
    S.rankSource = e.target.value; store.set('nv-rank-source', S.rankSource);
    applyRanking(); e.target.blur(); render(true);
    toast('RANKINGS', `Now using <b style="all:unset;font-weight:700">${h(activeSource().label)}</b> across the board, candidates and mocks.`, '', 3000);
  }
});
document.addEventListener('submit', async (e) => {
  if (e.target.id === 'needs-form') { e.preventDefault(); return actions['save-needs'](null, e); }
  if (e.target.id !== 'auth-form') return;
  e.preventDefault();
  const f = new FormData(e.target);
  const mode = e.target.dataset.mode;
  try {
    const { user } = await api(`/api/auth/${mode === 'login' ? 'login' : 'register'}`, { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
    S.user = user; closeModal();
    await Promise.all([load.wishlist(), load.mocks(), load.boards()]);
    render(true);
    toast(mode === 'login' ? 'SIGNED IN' : 'WELCOME TO THE NEST', `Hi ${h(user.username)}${user.isAdmin ? ' — you are the admin (first account) and can edit the needs board.' : '.'}`);
  } catch (err) { $('#auth-err').textContent = err.message; }
});

// drag-and-drop reorder for My Targets
let dragIdx = null;
document.addEventListener('dragstart', (e) => { const r = e.target.closest?.('.trow'); if (!r) return; dragIdx = Number(r.dataset.idx); r.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; });
document.addEventListener('dragend', (e) => { e.target.closest?.('.trow')?.classList.remove('drag'); document.querySelectorAll('.trow.over').forEach((x) => x.classList.remove('over')); });
document.addEventListener('dragover', (e) => { const r = e.target.closest?.('.trow'); if (!r || dragIdx == null) return; e.preventDefault(); document.querySelectorAll('.trow.over').forEach((x) => x.classList.remove('over')); r.classList.add('over'); });
document.addEventListener('drop', async (e) => {
  const r = e.target.closest?.('.trow'); if (!r || dragIdx == null) return;
  e.preventDefault();
  const to = Number(r.dataset.idx);
  if (r.dataset.list === 'board') {
    const b = curBoard();
    const [moved] = b.items.splice(dragIdx, 1); b.items.splice(to, 0, moved);
    dragIdx = null; saveBoard(b); return render(true);
  }
  const visible = S.wishlist.filter((w) => S.pmap.has(w.id));
  const [moved] = visible.splice(dragIdx, 1); visible.splice(to, 0, moved);
  S.wishlist = [...visible, ...S.wishlist.filter((w) => !S.pmap.has(w.id))];
  dragIdx = null; render(true); await saveWishlist();
});

// ------------------------------------------------------------------ live updates
let refreshTimer;
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('hello', () => setLive(true));
  es.onerror = () => setLive(false);
  es.addEventListener('update', async (e) => {
    const ev = JSON.parse(e.data);
    setLive(true);
    if (ev.type === 'pick') {
      const p = ev.pick; const t = team(p.teamId); const rav = p.teamId === RAV();
      S.fresh.add(p.overall); setTimeout(() => S.fresh.delete(p.overall), 4000);
      const wanted = wishSet().has(p.athlete.id);
      toast(rav ? '🐦‍⬛ THE RAVENS SELECT' : `THE PICK IS IN · #${p.overall}`,
        `<b style="all:unset;font-weight:700">${h(t.abbr)}</b> — ${h(p.athlete.name)} ${posTag(p.athlete.pos)}${wanted && !rav ? '<div class="note">One of your targets is off the board.</div>' : ''}`, rav ? 'rav' : '');
    }
    if (ev.type === 'news') toast('NEWS WIRE', `${ev.count} new stor${ev.count > 1 ? 'ies' : 'y'}: ${h(ev.headline)}`);
    // Coalesce bursts of events into one refetch.
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      const jobs = [load.state()];
      if (['draft', 'pick', 'prospects'].includes(ev.type)) jobs.push(load.prospects());
      if (ev.type === 'news') jobs.push(load.news());
      if (ev.type === 'needs') jobs.push(load.needs());
      await Promise.allSettled(jobs);
      render();
    }, 400);
  });
}

// Safety net in case the stream silently drops: refresh the snapshot every 2 minutes.
setInterval(async () => { await Promise.allSettled([load.state(), load.news()]); renderChrome(); }, 120_000);

(async function boot() {
  render(true);
  await Promise.allSettled([load.me(), load.state(), load.prospects(), load.news(), load.needs()]);
  await Promise.allSettled([load.wishlist(), load.mocks(), load.boards()]);
  render(true);
  connect();
})();
