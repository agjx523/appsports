/* SetProb model dashboard — vanilla JS SPA */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  data: {},          // cbb/nba/nfl/tennis/props_nba/props_nfl/meta
  tab: "cbb",
  openGames: new Set(),
  propsTab: "nba",
  propFilters: { stat: "all", chance: "50", last5: "any", minutes: "0", side: "over", q: "" },
  picks: JSON.parse(localStorage.getItem("setprob_picks") || "[]"),
};

const SPORT_LABEL = { cbb: "College Basketball", nba: "NBA", nfl: "NFL", tennis: "Tennis", props: "Player Props" };

/* ------------------------------------------------------------- loading */

async function loadAll() {
  const files = ["cbb", "nba", "nfl", "tennis", "props_nba", "props_nfl", "meta"];
  await Promise.all(files.map(async f => {
    try {
      const r = await fetch(`/data/${f}.json`, { cache: "no-store" });
      state.data[f] = r.ok ? await r.json() : null;
    } catch { state.data[f] = null; }
  }));
}

function fmtDate(d) {
  if (!d) return "";
  const dt = new Date(d + "T12:00:00");
  return dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
function fmtDateLong(d) {
  const dt = new Date(d + "T12:00:00");
  return dt.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}
function pct(x) { return Math.round((x ?? 0) * 100); }

function confClass(c) {
  if (!c) return "low";
  if (c.startsWith("Strong")) return "strong";
  if (c.startsWith("Moderate")) return "moderate";
  return "low";
}

/* ------------------------------------------------------------- toast / drawer */

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2200);
}

function savePicks() {
  localStorage.setItem("setprob_picks", JSON.stringify(state.picks));
  $("#picks-count").textContent = state.picks.length;
  renderDrawer();
}

function addPick(p) {
  const key = p.key;
  const i = state.picks.findIndex(x => x.key === key);
  if (i >= 0) { state.picks.splice(i, 1); toast("Removed from picks"); }
  else { state.picks.push(p); toast("Added to picks"); }
  savePicks();
  render();
}

function renderDrawer() {
  $("#drawer-date").textContent = fmtDateLong(new Date().toISOString().slice(0, 10));
  const body = $("#drawer-body");
  if (!state.picks.length) {
    body.innerHTML = `<div class="drawer-empty">No picks yet.<br><br>Click a team name on any match to add it, or tap a prop line.</div>`;
    return;
  }
  body.innerHTML = state.picks.map(p => `
    <div class="pick-item">
      <div class="pi-top"><span>${esc(p.label)}</span>
        <button class="pi-x" data-rm="${esc(p.key)}">✕</button></div>
      <div class="pi-sub">${esc(p.sub || "")}</div>
    </div>`).join("");
  $$(".pi-x", body).forEach(b => b.onclick = () => {
    state.picks = state.picks.filter(x => x.key !== b.dataset.rm);
    savePicks(); render();
  });
}

/* ------------------------------------------------------------- game rendering */

function splitBar(pa, pb, la, lb) {
  const wa = Math.max(6, Math.min(94, pct(pa)));
  return `<div class="splitbar">
    <span class="away ${pa < 0.35 ? "low" : ""}" style="width:${wa}%">${pct(pa)}%${la ? " · " + esc(la) : ""}</span>
    <span class="home ${pb < 0.35 ? "low" : ""}" style="width:${100 - wa}%">${pct(pb)}%${lb ? " · " + esc(lb) : ""}</span>
  </div>`;
}

function factorRow(name, d, opts = {}) {
  const a = d.away ?? d.p1 ?? 0, b = d.home ?? d.p2 ?? 0;
  const wa = Math.max(4, Math.min(96, pct(a)));
  const sa = opts.left ?? "", sb = opts.right ?? "";
  const note = opts.note ? `<span class="f-note">${opts.note}</span>` : "";
  return `<div class="factor">
    <div class="f-top"><span class="f-name">${esc(name)}</span>${note}</div>
    <div class="f-bar">
      <span class="a ${a < 0.12 ? "extreme" : ""}" style="width:${wa}%">${a < 0.12 ? pct(a) + "%" : ""}</span>
      <span class="b ${b < 0.12 ? "extreme" : ""}" style="width:${100 - wa}%">${b < 0.12 ? pct(b) + "%" : ""}</span>
    </div>
    ${(sa || sb) ? `<div class="f-sides"><span>${esc(sa)}</span><span>${esc(sb)}</span></div>` : ""}
  </div>`;
}

function gameCard(g) {
  const open = state.openGames.has(g.id);
  const kh = g.kalshi ? pct(g.kalshi.home) : null;
  const ka = g.kalshi ? pct(g.kalshi.away) : null;
  const marketFav = g.market_fav_prob != null ? pct(g.market_fav_prob) : null;
  const edgeCls = (g.edge ?? 0) >= 0 ? "edge-pos" : "edge-neg";
  const edgeTxt = g.edge != null ? `Edge: ${g.edge > 0 ? "+" : ""}${g.edge}%` : "";
  const d = g.detail || {};

  const factors = [
    d.elo && factorRow("ELO", d.elo, {
      left: `${pct(d.elo.away)}%`, right: `${pct(d.elo.home)}%`,
      note: `<a href="#accuracy/${g._sport || state.tab}">view accuracy ›</a>`,
    }),
    d.form && factorRow("SEASON FORM", d.form, {
      left: `${pct(d.form.away)}%`, right: `${pct(d.form.home)}%`,
      note: `last 10 weighted`,
    }),
    d.recent && factorRow("RECENT FORM", d.recent, {
      left: `${pct(d.recent.away)}%`, right: `${pct(d.recent.home)}%`,
      note: `last 5 · ${d.recent.last5?.away ?? ""} / ${d.recent.last5?.home ?? ""} margin`,
    }),
    d.point_diff && factorRow("POINT DIFF", d.point_diff, {
      left: d.point_diff.text?.away, right: d.point_diff.text?.home,
      note: `season scoring margin`,
    }),
    d.player_value && factorRow("PLAYER VALUE", d.player_value, {
      left: `${d.player_value.ratings?.away ?? 20} rating`, right: `${d.player_value.ratings?.home ?? 20} rating`,
      note: (d.player_value.injuries?.home?.length || d.player_value.injuries?.away?.length)
        ? `<a href="javascript:void(0)" onclick="alert(${esc(JSON.stringify([
          ...(d.player_value.injuries?.home || []).map(i => `${i.name}: ${i.status}`),
          ...(d.player_value.injuries?.away || []).map(i => `${i.name}: ${i.status}`),
        ].join("\n") || "No injuries reported"))})">view injuries ›</a>` : `roster production`,
    }),
    d.offense && factorRow("OFFENSE", d.offense, {
      left: d.offense.text?.away, right: d.offense.text?.home, note: `points per game`,
    }),
    d.defense && factorRow("DEFENSE", d.defense, {
      left: d.defense.text?.away, right: d.defense.text?.home, note: `points allowed`,
    }),
  ].filter(Boolean).join("");

  const favName = g.fav === "home" ? g.home.name : g.away.name;
  const modelLine = g.kalshi
    ? `Our model: <b>${pct(g.fav_prob)}%</b> · Odds (Kalshi): <b>${marketFav}%</b> · <span class="${(g.edge ?? 0) >= 0 ? "" : "neg"}">${edgeTxt}</span> · ${esc(g.market_note || "")}`
    : `Our model: <b>${pct(g.fav_prob)}%</b>`;

  return `<div class="game ${open ? "open" : ""}" data-gid="${esc(g.id)}">
    <div class="game-row" onclick="toggleGame('${esc(g.id)}')">
      <div class="g-time">${esc(g.time_et)}<span class="g-date">${g._showDate ? esc(fmtDate(g.date_et)) : ""}</span></div>
      <div class="g-teams">
        <div class="g-team">
          ${g.away.logo ? `<img src="${esc(g.away.logo)}" alt="">` : ""}
          <span class="nm">${esc(g.away.name)}</span><span class="rec">${esc(g.away.record || "")}</span>
        </div>
        <div class="g-team">
          ${g.home.logo ? `<img src="${esc(g.home.logo)}" alt="">` : ""}
          <span class="nm">${esc(g.home.name)}</span><span class="rec">${esc(g.home.record || "")} · <span class="home-tag">HOME</span></span>
        </div>
      </div>
      ${splitBar(g.prob_away, g.prob_home, "", "")}
      <div class="g-chips">
        <span class="chip ${confClass(g.confidence)}">${esc(g.confidence)}</span>
        ${g.kalshi ? `<span class="chip market">Kalshi ${marketFav}%</span>` : ""}
        ${g.edge != null ? `<span class="chip ${edgeCls}">${edgeTxt}</span>` : ""}
        ${g.market_note ? `<span class="chip ${g.market_note.includes("dis") ? "edge-neg" : ""}">${esc(g.market_note)}</span>` : ""}
      </div>
      <div class="g-chev">▾</div>
    </div>
    <div class="game-detail">
      <div class="match-head">
        <div class="mh-team">
          <div class="mh-name">${esc(g.away.name)}</div>
          <div class="mh-rec">${esc(g.away.record || "")} (${esc(g.away.record_home || "–")} Home, ${esc(g.away.record_road || "–")} Away)</div>
        </div>
        <div class="mh-vs">vs<span class="type">${esc(g.type || "Regular season")}</span></div>
        <div class="mh-team">
          <div class="mh-name">${esc(g.home.name)}${g.completed ? ` (${esc(g.score?.away)}–${esc(g.score?.home)})` : ""}</div>
          <div class="mh-rec">${esc(g.home.record || "")} (${esc(g.home.record_home || "–")} Home, ${esc(g.home.record_road || "–")} Away) · HOME</div>
        </div>
      </div>
      <div class="prob-head">
        <div class="pct a">${pct(g.prob_away)}%</div>
        <div class="mid">Probability: <b>${esc(favName)}</b> ${pct(g.fav_prob)}%</div>
        <div class="pct b">${pct(g.prob_home)}%</div>
      </div>
      ${factors}
      <div class="model-line">${modelLine}</div>
      <div class="pick-line">Probability<span class="arrow">→</span> Favor ${esc(favName)} (${pct(g.fav_prob)}% prob) · ${esc(g.confidence)}</div>
      <div class="add-row">
        <button class="add-btn ${isPicked(`g:${g.id}:away`) ? "on" : ""}" onclick="event.stopPropagation();pickTeam('${esc(g.id)}','away')">${esc(g.away.name)}</button>
        <button class="add-btn ${isPicked(`g:${g.id}:home`) ? "on" : ""}" onclick="event.stopPropagation();pickTeam('${esc(g.id)}','home')">${esc(g.home.name)}</button>
      </div>
    </div>
  </div>`;
}

function isPicked(key) { return state.picks.some(p => p.key === key); }

/* ------------------------------------------------------------- pages */

function accCard(acc, sport) {
  if (!acc) return "";
  return `<div class="acc-card">
    <div class="acc-tile accent"><div class="big">${acc.overall ?? "–"}%</div><div class="lbl">Overall</div><div class="sub">${acc.overall_n ?? 0} games</div></div>
    <div class="acc-tile"><div class="big">${acc.last7 ?? "–"}%</div><div class="lbl">Last 7 Days</div><div class="sub">${acc.last7_n ?? 0} games</div></div>
    <div class="acc-tile"><div class="big">${acc.last30 ?? "–"}%</div><div class="lbl">Last 30 Days</div><div class="sub">${acc.last30_n ?? 0} games</div></div>
    <a class="acc-link" href="#accuracy/${sport}">Full dashboard →</a>
  </div>`;
}

function sportPage(sport) {
  const d = state.data[sport];
  if (!d) return emptyPage(`No ${SPORT_LABEL[sport]} data yet. Hit ⟳ Refresh to build the model.`);
  const days = d.days || [];
  const total = days.reduce((s, x) => s + x.games.length, 0);
  const today = new Date().toISOString().slice(0, 10);
  const body = days.map(day => {
    const label = day.date === today ? "Today's Games" : "Upcoming Games";
    return `<h2 class="sec-title">${label}</h2>
      <div class="sec-sub">${day.games.length} games · ${esc(fmtDate(day.date))}</div>
      <div class="sport-group">
        <div class="group-head"><span class="g-name">${esc(d.label)}</span><span class="g-count">${day.games.length} matches</span></div>
        ${day.games.map(g => gameCard({ ...g, _sport: sport, _showDate: days.length > 1 })).join("")}
      </div>`;
  }).join("");
  return `
    <p class="lede">${esc(d.description || "")}</p>
    ${accCard(d.accuracy, sport)}
    ${total === 0 ? `<div class="notice">No upcoming games on the board right now — the season board still tracks accuracy below.</div>` : body}
  `;
}

function tennisPage() {
  const d = state.data.tennis;
  if (!d) return emptyPage("No tennis data yet. Hit ⟳ Refresh to build the model.");
  const today = d.today || [];
  const recent = d.recent || [];
  const matchRow = (m) => {
    const open = state.openGames.has(m.id);
    const favName = m.fav === "p1" ? m.p1.name : m.p2.name;
    return `<div class="game ${open ? "open" : ""}" data-gid="${esc(m.id)}">
      <div class="game-row" onclick="toggleGame('${esc(m.id)}')">
        <div class="g-time">${esc(m.time_et)}<span class="g-date">${esc(m.tour)}</span></div>
        <div class="g-teams">
          <div class="g-team"><span class="nm">${esc(m.p1.name)}</span><span class="rec">${esc(m.p1.country || "")}${m.completed && m.winner_actual === "p1" ? " · ✓" : ""}</span></div>
          <div class="g-team"><span class="nm">${esc(m.p2.name)}</span><span class="rec">${esc(m.p2.country || "")}${m.completed && m.winner_actual === "p2" ? " · ✓" : ""}</span></div>
        </div>
        ${splitBar(m.prob_p2, m.prob_p1, "", "")}
        <div class="g-chips">
          <span class="chip ${confClass(m.confidence)}">${esc(m.confidence)}</span>
          ${m.completed ? `<span class="chip">${esc(m.note || m.status || "Final")}</span>` : `<span class="chip">${esc(m.tournament || "")}</span>`}
        </div>
        <div class="g-chev">▾</div>
      </div>
      <div class="game-detail">
        <div class="match-head">
          <div class="mh-team"><div class="mh-name">${esc(m.p1.name)}</div><div class="mh-rec">${esc(m.tournament || "")} · ${esc(m.draw || "")}</div></div>
          <div class="mh-vs">vs<span class="type">${m.completed ? "Final" : esc(m.status || "Scheduled")}</span></div>
          <div class="mh-team"><div class="mh-name">${esc(m.p2.name)}</div><div class="mh-rec">${esc(m.p1.score || "")} – ${esc(m.p2.score || "")}</div></div>
        </div>
        <div class="prob-head">
          <div class="pct a">${pct(m.prob_p2)}%</div>
          <div class="mid">Probability: <b>${esc(favName)}</b> ${pct(m.fav_prob)}%</div>
          <div class="pct b">${pct(m.prob_p1)}%</div>
        </div>
        ${m.detail?.elo && factorRow("ELO (ROLLING)", { away: m.detail.elo.p2, home: m.detail.elo.p1, p2: m.detail.elo.p2, p1: m.detail.elo.p1 }, {
          left: `${m.detail.elo.ratings.p2} rating`, right: `${m.detail.elo.ratings.p1} rating` })}
        ${m.detail?.form && factorRow("RECENT FORM", { away: m.detail.form.p2, home: m.detail.form.p1 }, {
          left: `${pct(m.detail.form.recent.p2)}% win rate`, right: `${pct(m.detail.form.recent.p1)}% win rate`, note: `last 30 days, weighted`,
        })}
        <div class="model-line">Our model: <b>${pct(m.fav_prob)}%</b>${m.completed ? ` · Actual: ${esc(m.winner_actual === "p1" ? m.p1.name : m.p2.name)}` : ""}</div>
        <div class="pick-line">Probability<span class="arrow">→</span> Favor ${esc(favName)} (${pct(m.fav_prob)}% prob) · ${esc(m.confidence)}</div>
        <div class="add-row">
          <button class="add-btn ${isPicked(`t:${m.id}:p1`) ? "on" : ""}" onclick="event.stopPropagation();pickTennis('${esc(m.id)}','p1')">${esc(m.p1.name)}</button>
          <button class="add-btn ${isPicked(`t:${m.id}:p2`) ? "on" : ""}" onclick="event.stopPropagation();pickTennis('${esc(m.id)}','p2')">${esc(m.p2.name)}</button>
        </div>
      </div>
    </div>`;
  };
  return `
    <p class="lede">${esc(d.description || "")}</p>
    ${accCard(d.accuracy, "tennis")}
    <h2 class="sec-title">Today's Matches</h2>
    <div class="sec-sub">${today.length} matches · ${esc(fmtDate(new Date().toISOString().slice(0, 10)))}</div>
    <div class="sport-group">
      <div class="group-head"><span class="g-name">Tennis</span><span class="g-count">${today.length} matches · ATP / WTA / Challenger</span></div>
      ${today.length ? today.map(matchRow).join("") : `<div style="padding:20px;color:var(--faint)">No matches listed today.</div>`}
    </div>
    <h2 class="sec-title">Recent Games</h2>
    <div class="sec-sub">Last completed matches</div>
    <div class="sport-group">
      ${recent.map(matchRow).join("") || `<div style="padding:20px;color:var(--faint)">Nothing yet.</div>`}
    </div>
  `;
}

/* ------------------------------------------------------------- props */

const STAT_LABELS = {
  pts: "points", reb: "rebounds", ast: "assists", blk: "blocks", stl: "steals", tpm: "threes", pra: "points+rebounds+assists",
  pass_yds: "passing yards", rec_yds: "receiving yards", rush_yds: "rushing yards",
  pass_att: "passing attempts", receptions: "receptions", rec: "receptions",
};

function propsPage() {
  const key = `props_${state.propsTab}`;
  const d = state.data[key];
  const f = state.propFilters;
  const toggle = `<div class="filters">
    <div class="seg">
      <button class="${state.propsTab === "nba" ? "on" : ""}" onclick="setPropsTab('nba')">NBA</button>
      <button class="${state.propsTab === "nfl" ? "on" : ""}" onclick="setPropsTab('nfl')">NFL</button>
    </div>
    <label>Side</label>
    <div class="seg">
      <button class="${f.side === "over" ? "on" : ""}" onclick="setPFilter('side','over')">Over</button>
      <button class="${f.side === "under" ? "on" : ""}" onclick="setPFilter('side','under')">Under</button>
    </div>
    <label>Chance</label>
    <select onchange="setPFilter('chance',this.value)">
      ${["50", "60", "70", "80", "90"].map(v => `<option value="${v}" ${f.chance === v ? "selected" : ""}>${v}% or more</option>`).join("")}
    </select>
    <label>Last 5</label>
    <select onchange="setPFilter('last5',this.value)">
      <option value="any" ${f.last5 === "any" ? "selected" : ""}>Any</option>
      <option value="all" ${f.last5 === "all" ? "selected" : ""}>Hit all 5</option>
      <option value="4" ${f.last5 === "4" ? "selected" : ""}>Hit 4 or more of 5</option>
    </select>
    <label>Minutes</label>
    <select onchange="setPFilter('minutes',this.value)">
      ${[["0", "Any"], ["20", "20+"], ["25", "25+"], ["30", "30+"], ["35", "35+"]].map(([v, l]) => `<option value="${v}" ${f.minutes === v ? "selected" : ""}>${l}</option>`).join("")}
    </select>
    <label>Stat</label>
    <select onchange="setPFilter('stat',this.value)">
      <option value="all">All stats</option>
      ${[...new Set((d?.lines || []).map(l => l.stat_key))].map(s => `<option value="${s}" ${f.stat === s ? "selected" : ""}>${esc(STAT_LABELS[s] || s)}</option>`).join("")}
    </select>
    <input type="text" placeholder="Search player…" value="${esc(f.q)}" onchange="setPFilter('q',this.value)">
  </div>`;

  if (!d || !d.lines) return toggle + emptyPage(`No ${state.propsTab.toUpperCase()} prop lines right now. Hit ⟳ Refresh — lines appear when Kalshi lists games.`);

  let lines = d.lines.slice();
  if (f.side === "under") lines = lines.map(l => ({ ...l, chance_view: l.under_chance, line_view: `Under ${l.threshold}+ ${l.stat}`, is_under: true }));
  else lines = lines.map(l => ({ ...l, chance_view: l.chance, line_view: `${l.threshold}+ ${l.stat}` }));
  lines = lines.filter(l =>
    l.chance_view >= (parseInt(f.chance) / 100) &&
    (f.stat === "all" || l.stat_key === f.stat) &&
    (f.last5 === "any" || (f.last5 === "all" ? l.hit_last5 >= 5 : l.hit_last5 >= 4)) &&
    (parseInt(f.minutes) === 0 || (l.min_avg || 0) >= parseInt(f.minutes)) &&
    (!f.q || l.player_name.toLowerCase().includes(f.q.toLowerCase()))
  );
  lines.sort((a, b) => b.chance_view - a.chance_view);

  const rows = lines.map(l => {
    const opp = l.opponent ? `${l.opponent.home ? "vs" : "at"} ${esc(l.opponent.abbr || l.opponent.name)} · ${l.opponent.home ? "Home" : "Away"}` : "";
    const chips = (l.last5 || []).map(g => `<span class="c ${g.hit ? "hit" : ""}">${g.v}</span>`).join("");
    return `<div class="prop-row" onclick="pickProp('${esc(l.ticker)}')">
      <div class="rank">${l.rank}</div>
      <div>
        <div class="pl-name">${esc(l.player_name)}<span class="team">${esc(l.team || "")}</span></div>
        <div class="pl-sub">${opp}${l.position ? " · " + esc(l.position) : ""}${l.avg15 != null ? " · avg " + l.avg15 : ""}${l.min_avg ? " · " + l.min_avg + " min" : ""}</div>
      </div>
      <div class="line-v">${esc(l.line_view)}</div>
      <div class="chance ${l.chance_view < 0.6 ? "mid" : ""}">${pct(l.chance_view)}%</div>
      <div class="chips5" title="last 5, most recent first">${chips}</div>
      <div class="hit15" style="color:var(--muted);font-size:11.5px;font-weight:700">${l.hit_last15} of ${Math.min(l.games_played, 15)} games</div>
    </div>`;
  }).join("");

  const combos = d.combos || {};
  const comboCard = (title, list) => {
    const c = (list || [])[0];
    return `<div class="combo-card">
      <h4>${title}</h4>
      ${c ? c.legs.map(l => `<div class="leg">${esc(l.player_name)} — ${esc(l.threshold)}+ ${esc(l.stat)} <span class="sub">${pct(l.chance)}% · ${l.hit_last5}/5</span></div>`).join("")
        : `<div class="empty">No combo fits the price window right now.</div>`}
      ${c ? `<div class="cost">Cost ≈ $${c.cost} to win $10 · combined chance ${pct(c.combined_chance)}%${c.sparse ? " · rests on fewer than 15 games" : ""}</div>
      <button class="use" onclick='useCombo(${JSON.stringify((c.legs || []).map(l => l.ticker))})'>Use this combo</button>` : ""}
    </div>`;
  };

  return `
    <p class="lede">Player props with Kalshi prices joined to recent game logs. ${d.updated ? "Prices from Kalshi, updated " + esc(new Date(d.updated).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })) : ""} · ${d.games?.length || 0} games.</p>
    ${toggle}
    <div class="sport-group" style="margin-top:6px">
      <div class="group-head"><span class="g-name">SetProb Chance Rank</span><span class="g-count">${lines.length} lines at ${esc(f.chance)}% or higher</span></div>
      ${rows || `<div style="padding:20px;color:var(--faint)">No lines match the filters.</div>`}
    </div>
    <h2 class="sec-title">Combo Generator</h2>
    <div class="sec-sub">Ready-made pairs and triples inside fixed price windows, ranked by combined recent hit rate. One line per player and per team.</div>
    <div class="combo-grid">
      ${comboCard("The Open Look · pair ($4.80–$5.70)", combos.open_pair)}
      ${comboCard("The Open Look · triple ($4.80–$5.70)", combos.open_triple)}
      ${comboCard("Half Court Shot · pair ($3.50–$4.20)", combos.half_pair)}
      ${comboCard("Half Court Shot · triple ($3.50–$4.20)", combos.half_triple)}
    </div>
    <details class="panel-card howto"><summary style="cursor:pointer;font-weight:800">How to use this page</summary>
      <ol>
        <li><b>What a line is.</b> A line such as 20+ points at 55% means Kalshi's price says there is about a 55% chance the player scores 20 or more tonight. The chance comes from the Kalshi market.</li>
        <li><b>The Chance filter.</b> Shows only lines at or above the chosen band.</li>
        <li><b>The Last 5 filter.</b> Hit all 5 shows only lines the player reached in each of his last 5 games; 4 or more relaxes that. Minutes keeps players averaging at least that many minutes.</li>
        <li><b>The chips under each line.</b> The five boxes are his last five games for that stat (most recent first, bold-green = he reached the line).</li>
        <li><b>Combo Generator.</b> Pairs and triples whose combined buy price lands in the window, with one line per player and per team.</li>
        <li><b>Over and Under.</b> Under shows the other side of the same lines; its chance is 100% minus the Kalshi over price.</li>
        <li><b>Building a combo.</b> Tap a line to add it to your slip.</li>
      </ol>
    </details>
  `;
}

/* ------------------------------------------------------------- accuracy */

function accuracyPage(sport) {
  const d = state.data[sport];
  const acc = d?.accuracy;
  if (!acc) return emptyPage("No accuracy data yet.");
  const row = r => `<tr>
    <td>${esc(r.date)}</td>
    <td class="strong">${esc(r.matchup)}</td>
    <td>${esc(r.type)}</td>
    <td>${esc(r.fav_team)} (${pct(r.prob)}%)</td>
    <td>${esc(r.actual || "n/a")}</td>
    <td class="${r.result === "correct" ? "ok" : r.result === "wrong" ? "no" : ""}">${r.result === "correct" ? "✓ Correct" : r.result === "wrong" ? "✗ Wrong" : "Pending"}</td>
  </tr>`;
  return `
    <h2 class="sec-title">${esc(SPORT_LABEL[sport] || sport)} Model Accuracy</h2>
    <div class="sec-sub">Every prediction this model has made, scored automatically as results come in.</div>
    ${accCard(acc, sport)}
    <div class="panel-card">
      <h3>By Confidence</h3>
      <table class="tbl"><tr><th>Tier</th><th>Games</th><th>Accuracy</th></tr>
        ${(acc.by_tier || []).map(t => `<tr><td class="strong">${esc(t.tier)}</td><td>${t.games}</td><td class="${t.accuracy >= 70 ? "ok" : ""}">${t.accuracy ?? "–"}%</td></tr>`).join("")}
      </table>
    </div>
    <div class="panel-card">
      <h3>By Month</h3>
      <table class="tbl"><tr><th>Month</th><th>Games</th><th>Accuracy</th></tr>
        ${(acc.by_month || []).map(t => `<tr><td class="strong">${esc(t.month)}</td><td>${t.games}</td><td>${t.accuracy ?? "–"}%</td></tr>`).join("")}
      </table>
    </div>
    <div class="panel-card">
      <h3>All Games</h3>
      <table class="tbl">
        <tr><th>Date</th><th>Matchup</th><th>Type</th><th>Probability</th><th>Actual</th><th>Result</th></tr>
        ${(acc.all_games || []).map(row).join("")}
      </table>
    </div>
  `;
}

function emptyPage(msg) {
  return `<div class="notice" style="margin-top:26px">${esc(msg)}</div>`;
}

/* ------------------------------------------------------------- router + actions */

function toggleGame(id) {
  state.openGames.has(id) ? state.openGames.delete(id) : state.openGames.add(id);
  render();
}

function findGame(id) {
  for (const sport of ["cbb", "nba", "nfl"]) {
    const d = state.data[sport];
    for (const day of (d?.days || [])) {
      const g = day.games.find(x => x.id === id);
      if (g) return g;
    }
  }
  return null;
}

function pickTeam(gid, side) {
  const g = findGame(gid);
  if (!g) return;
  const key = `g:${gid}:${side}`;
  const team = side === "home" ? g.home : g.away;
  addPick({
    key, label: team.name,
    sub: `${SPORT_LABEL[state.tab] || ""} · ${pct(side === "home" ? g.prob_home : g.prob_away)}% · ${g.confidence} · ${g.time_et}`,
  });
}

function pickTennis(mid, side) {
  const d = state.data.tennis;
  const m = [...(d?.today || []), ...(d?.recent || [])].find(x => x.id === mid);
  if (!m) return;
  const key = `t:${mid}:${side}`;
  const p = side === "p1" ? m.p1 : m.p2;
  addPick({
    key, label: p.name,
    sub: `Tennis · ${pct(side === "p1" ? m.prob_p1 : m.prob_p2)}% · ${m.confidence} · ${m.tournament || ""}`,
  });
}

function pickProp(ticker) {
  const d = state.data[`props_${state.propsTab}`];
  const l = (d?.lines || []).find(x => x.ticker === ticker);
  if (!l) return;
  const key = `p:${ticker}`;
  addPick({
    key,
    label: `${l.player_name} — ${l.threshold}+ ${l.stat}`,
    sub: `${state.propsTab.toUpperCase()} props · Kalshi ${pct(l.chance)}% · ${l.hit_last5}/5 last games`,
  });
}

function useCombo(tickers) {
  const d = state.data[`props_${state.propsTab}`];
  for (const t of tickers) {
    const l = (d?.lines || []).find(x => x.ticker === t);
    if (l && !isPicked(`p:${t}`)) {
      state.picks.push({
        key: `p:${t}`,
        label: `${l.player_name} — ${l.threshold}+ ${l.stat}`,
        sub: `${state.propsTab.toUpperCase()} combo leg · Kalshi ${pct(l.chance)}%`,
      });
    }
  }
  savePicks();
  toast("Combo added to picks");
  render();
}

function setPropsTab(t) { state.propsTab = t; render(); }
function setPFilter(k, v) { state.propFilters[k] = v; render(); }

function route() {
  const h = location.hash.replace(/^#/, "") || "cbb";
  const [tab, arg] = h.split("/");
  return { tab, arg };
}

function render() {
  const { tab, arg } = route();
  state.tab = tab;
  $$("#nav-tabs a").forEach(a => a.classList.toggle("active", a.dataset.tab === tab || (tab === "accuracy" && a.dataset.tab === arg)));
  const app = $("#app");
  if (tab === "accuracy") {
    app.innerHTML = accuracyPage(arg || "cbb");
  } else if (tab === "props") {
    app.innerHTML = propsPage();
  } else if (tab === "tennis") {
    app.innerHTML = tennisPage();
  } else if (["cbb", "nba", "nfl"].includes(tab)) {
    app.innerHTML = sportPage(tab);
  } else {
    app.innerHTML = sportPage("cbb");
  }
  $("#nav-date").textContent = fmtDate(new Date().toISOString().slice(0, 10));
  $("#picks-count").textContent = state.picks.length;
  const meta = state.data.meta;
  $("#footer").innerHTML = `Model structure: margin-based Elo + season form + point differential + roster production, blended in logit space.
    Data: ESPN public results & stats · Market prices: Kalshi public data${meta?.updated ? " · Updated " + esc(new Date(meta.updated).toLocaleString()) : ""}.<br>
    Independent research tool built to mirror SetProb's model layout. Not affiliated with SetProb or Kalshi. Probabilities are estimates, not guarantees.`;
}

/* ------------------------------------------------------------- refresh */

async function triggerRefresh() {
  const btn = $("#refresh-btn");
  try {
    await fetch("/api/refresh", { method: "POST" });
    btn.textContent = "⟳ Updating…";
    toast("Refreshing model data — first build takes a few minutes");
    const iv = setInterval(async () => {
      try {
        const r = await fetch("/api/status");
        const j = await r.json();
        if (j.done) {
          clearInterval(iv);
          btn.textContent = "⟳ Refresh";
          await loadAll();
          render();
          toast(j.error ? `Refresh error: ${j.error}` : "Data updated");
        }
      } catch { clearInterval(iv); btn.textContent = "⟳ Refresh"; }
    }, 2500);
  } catch {
    toast("Server not reachable — run python3 refresh.py in the project folder");
  }
}

/* ------------------------------------------------------------- boot */

window.toggleGame = toggleGame;
window.pickTeam = pickTeam;
window.pickTennis = pickTennis;
window.pickProp = pickProp;
window.useCombo = useCombo;
window.setPropsTab = setPropsTab;
window.setPFilter = setPFilter;

document.addEventListener("DOMContentLoaded", async () => {
  $("#picks-btn").onclick = () => { $("#drawer").classList.add("open"); $("#overlay").classList.add("on"); };
  $("#drawer-close").onclick = () => { $("#drawer").classList.remove("open"); $("#overlay").classList.remove("on"); };
  $("#overlay").onclick = () => { $("#drawer").classList.remove("open"); $("#overlay").classList.remove("on"); };
  $("#refresh-btn").onclick = triggerRefresh;
  window.addEventListener("hashchange", render);
  await loadAll();
  render();
});
