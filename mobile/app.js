/* SetProb mobile — UI */
"use strict";

import * as S from "./sync.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let boards = null;            // { updated, mode, boards: {cbb,nba,nfl,tennis} }
let openGames = new Set();
let picks = JSON.parse(localStorage.getItem("setprob_picks") || "[]");
let statsSport = "cbb";
let busy = false;

const pct = x => Math.round((x ?? 0) * 100);
const confCls = c => c?.startsWith("Strong") ? "strong" : c?.startsWith("Moderate") ? "moderate" : "low";

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2400);
}

/* ------------------------------------------------------------ picks */

function savePicks() {
  localStorage.setItem("setprob_picks", JSON.stringify(picks));
  $("#picks-count").textContent = picks.length;
  renderSheet();
}

function togglePick(p) {
  const i = picks.findIndex(x => x.key === p.key);
  if (i >= 0) { picks.splice(i, 1); toast("Removed from picks"); }
  else { picks.push(p); toast("Added to picks"); }
  savePicks();
  render();
}

const isPicked = key => picks.some(p => p.key === key);

function renderSheet() {
  $("#sheet-date").textContent = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const body = $("#sheet-body");
  if (!picks.length) {
    body.innerHTML = `<div class="drawer-empty">No picks yet.<br><br>Tap a team name on any match to add it.</div>`;
    return;
  }
  body.innerHTML = picks.map(p => `
    <div class="pick-item">
      <div class="pi-top"><span>${esc(p.label)}</span><button class="pi-x" data-rm="${esc(p.key)}">✕</button></div>
      <div class="pi-sub">${esc(p.sub || "")}</div>
    </div>`).join("");
  $$(".pi-x", body).forEach(b => b.onclick = () => {
    picks = picks.filter(x => x.key !== b.dataset.rm);
    savePicks(); render();
  });
}

/* ------------------------------------------------------------ rendering */

function splitBar(pa, pb) {
  const wa = Math.max(8, Math.min(92, pct(pa)));
  return `<div class="splitbar">
    <span class="away ${pa < 0.35 ? "low" : ""}" style="width:${wa}%">${pct(pa)}%</span>
    <span class="home ${pb < 0.35 ? "low" : ""}" style="width:${100 - wa}%">${pct(pb)}%</span>
  </div>`;
}

function factorRow(name, d, opts = {}) {
  const a = d.away ?? d.p1 ?? 0, b = d.home ?? d.p2 ?? 0;
  const wa = Math.max(4, Math.min(96, pct(a)));
  return `<div class="factor">
    <div class="f-top"><span class="f-name">${esc(name)}</span>${opts.note ? `<span class="f-note">${opts.note}</span>` : ""}</div>
    <div class="f-bar">
      <span class="a" style="width:${wa}%">${a < 0.13 ? pct(a) + "%" : ""}</span>
      <span class="b" style="width:${100 - wa}%">${b < 0.13 ? pct(b) + "%" : ""}</span>
    </div>
    ${(opts.left || opts.right) ? `<div class="f-sides"><span>${esc(opts.left || "")}</span><span>${esc(opts.right || "")}</span></div>` : ""}
  </div>`;
}

function gameCard(g, sport) {
  const open = openGames.has(g.id);
  const d = g.detail || {};
  const favName = g.fav === "home" ? g.home.name : g.away.name;
  const kh = g.kalshi;
  const modelLine = kh
    ? `Our model: <b>${pct(g.fav_prob)}%</b> · Odds (Kalshi): <b>${pct(g.market_fav_prob)}%</b> · <span class="${(g.edge ?? 0) >= 0 ? "" : "neg"}">Edge: ${g.edge > 0 ? "+" : ""}${g.edge}%</span> · ${esc(g.market_note || "")}`
    : `Our model: <b>${pct(g.fav_prob)}%</b>`;

  const factors = [
    d.elo && factorRow("ELO", d.elo, {
      left: `${pct(d.elo.away)}%`, right: `${pct(d.elo.home)}%`,
      note: `ratings ${d.elo.ratings?.away} / ${d.elo.ratings?.home}`,
    }),
    d.form && factorRow("Season Form", d.form, {
      left: `${pct(d.form.away)}%`, right: `${pct(d.form.home)}%`, note: "recent margin, weighted",
    }),
    d.recent && factorRow("Recent Form", d.recent, {
      left: `${pct(d.recent.away)}%`, right: `${pct(d.recent.home)}%`, note: "last 5",
    }),
    d.point_diff && factorRow("Point Diff", d.point_diff, {
      left: d.point_diff.text?.away, right: d.point_diff.text?.home,
    }),
    d.player_value && factorRow("Player Value", d.player_value, {
      left: `${d.player_value.ratings?.away ?? 20} rating`, right: `${d.player_value.ratings?.home ?? 20} rating`,
      note: "roster production",
    }),
    d.offense && factorRow("Offense", d.offense, { left: d.offense.text?.away, right: d.offense.text?.home }),
    d.defense && factorRow("Defense", d.defense, { left: d.defense.text?.away, right: d.defense.text?.home }),
  ].filter(Boolean).join("");

  return `<div class="game ${open ? "open" : ""}" data-gid="${esc(g.id)}">
    <div class="game-row" data-toggle="${esc(g.id)}">
      <div class="game-top">
        <div class="game-time">${esc(g.time_et)}</div>
        <div class="game-chips">
          <span class="chip ${confCls(g.confidence)}">${esc(g.confidence)}</span>
          ${kh ? `<span class="chip market">Kalshi ${pct(g.market_fav_prob)}%</span>` : ""}
          ${g.edge != null ? `<span class="chip ${(g.edge ?? 0) >= 0 ? "edge-pos" : "edge-neg"}">Edge ${g.edge > 0 ? "+" : ""}${g.edge}%</span>` : ""}
        </div>
      </div>
      <div class="team-line">
        ${g.away.logo ? `<img src="${esc(g.away.logo)}" alt="">` : `<span style="width:22px"></span>`}
        <span class="nm">${esc(g.away.name)}</span>
        <span class="rec">${esc(g.away.record || "")}</span>
        <span class="pv a">${pct(g.prob_away)}%</span>
      </div>
      <div class="team-line">
        ${g.home.logo ? `<img src="${esc(g.home.logo)}" alt="">` : `<span style="width:22px"></span>`}
        <span class="nm">${esc(g.home.name)}<span class="home-tag">HOME</span></span>
        <span class="rec">${esc(g.home.record || "")}</span>
        <span class="pv b">${pct(g.prob_home)}%</span>
      </div>
      ${splitBar(g.prob_away, g.prob_home)}
      <div class="tap-hint">tap for breakdown</div>
    </div>
    <div class="game-detail">
      <div class="detail-title">Probability: <b>${esc(favName)}</b> ${pct(g.fav_prob)}% · ${esc(g.confidence)}</div>
      ${factors}
      <div class="model-line">${modelLine}</div>
      <div class="pick-line">Probability<span class="arrow">→</span> Favor ${esc(favName)} (${pct(g.fav_prob)}% prob)</div>
      <div class="add-row">
        <button class="add-btn ${isPicked(`g:${g.id}:away`) ? "on" : ""}" data-pick-team="${esc(g.id)}:away">${esc(g.away.name.split(" ").pop())}</button>
        <button class="add-btn ${isPicked(`g:${g.id}:home`) ? "on" : ""}" data-pick-team="${esc(g.id)}:home">${esc(g.home.name.split(" ").pop())}</button>
      </div>
    </div>
  </div>`;
}

function tennisCard(m) {
  const open = openGames.has(m.id);
  const favName = m.fav === "p1" ? m.p1.name : m.p2.name;
  return `<div class="game ${open ? "open" : ""}" data-gid="${esc(m.id)}">
    <div class="game-row" data-toggle="${esc(m.id)}">
      <div class="game-top">
        <div class="game-time">${esc(m.time_et)} · ${esc(m.tour)}</div>
        <div class="game-chips">
          <span class="chip ${confCls(m.confidence)}">${esc(m.confidence)}</span>
          ${m.completed ? `<span class="chip">Final</span>` : `<span class="chip">${esc(m.tournament || "")}</span>`}
        </div>
      </div>
      <div class="team-line"><span class="nm">${esc(m.p1.name)}</span><span class="rec">${esc(m.p1.country || "")}${m.completed && m.winner_actual === "p1" ? " ✓" : ""}</span><span class="pv b">${pct(m.prob_p1)}%</span></div>
      <div class="team-line"><span class="nm">${esc(m.p2.name)}</span><span class="rec">${esc(m.p2.country || "")}${m.completed && m.winner_actual === "p2" ? " ✓" : ""}</span><span class="pv a">${pct(m.prob_p2)}%</span></div>
      ${splitBar(m.prob_p2, m.prob_p1)}
      <div class="tap-hint">tap for breakdown</div>
    </div>
    <div class="game-detail">
      <div class="detail-title">Probability: <b>${esc(favName)}</b> ${pct(m.fav_prob)}% · ${esc(m.confidence)}</div>
      ${m.detail?.elo && factorRow("Rolling Elo", { away: m.detail.elo.p2, home: m.detail.elo.p1 }, {
        left: `${m.detail.elo.ratings?.p2} rating`, right: `${m.detail.elo.ratings?.p1} rating` })}
      ${m.detail?.form && factorRow("Recent Form", { away: m.detail.form.p2, home: m.detail.form.p1 }, {
        left: `${pct(m.detail.form.recent?.p2)}% win rate`, right: `${pct(m.detail.form.recent?.p1)}% win rate`, note: "30d weighted" })}
      <div class="model-line">Our model: <b>${pct(m.fav_prob)}%</b>${m.completed ? ` · Actual: ${esc(m.winner_actual === "p1" ? m.p1.name : m.p2.name)} ${esc(m.note || "")}` : ""}</div>
      <div class="add-row">
        <button class="add-btn ${isPicked(`t:${m.id}:p1`) ? "on" : ""}" data-pick-tennis="${esc(m.id)}:p1">${esc(m.p1.name.split(" ").pop())}</button>
        <button class="add-btn ${isPicked(`t:${m.id}:p2`) ? "on" : ""}" data-pick-tennis="${esc(m.id)}:p2">${esc(m.p2.name.split(" ").pop())}</button>
      </div>
    </div>
  </div>`;
}

function accTiles(acc) {
  if (!acc) return "";
  return `<div class="acc-row">
    <div class="acc-tile accent"><div class="big">${acc.overall ?? "–"}%</div><div class="lbl">Overall</div><div class="sub">${acc.overall_n ?? 0} games</div></div>
    <div class="acc-tile"><div class="big">${acc.last7 ?? "–"}%</div><div class="lbl">Last 7 Days</div><div class="sub">${acc.last7_n ?? 0} games</div></div>
    <div class="acc-tile"><div class="big">${acc.last30 ?? "–"}%</div><div class="lbl">Last 30 Days</div><div class="sub">${acc.last30_n ?? 0} games</div></div>
  </div>`;
}

function sportPage(sport) {
  const b = boards?.boards?.[sport];
  if (!b) return `<div class="empty">No data yet — tap ⟳ Refresh.</div>`;
  const days = b.days || [];
  const body = days.map(day => `
    <h2 class="sec-title">${day.date === S.todayET() ? "Today's Games" : "Upcoming"}</h2>
    <div class="sec-sub">${day.games.length} games · ${esc(S.fmtDate(day.date))}</div>
    <div class="group">
      <div class="group-head"><span class="g-name">${esc(b.label)}</span><span class="g-count">${day.games.length} matches</span></div>
      ${day.games.map(g => gameCard(g, sport)).join("")}
    </div>`).join("");
  return `
    <p class="lede">${esc(b.description || "")}</p>
    ${accTiles(b.accuracy)}
    ${days.length ? body : `<div class="notice">No upcoming games on the board right now.</div>`}
  `;
}

function tennisPage() {
  const b = boards?.boards?.tennis;
  if (!b) return `<div class="empty">No data yet — tap ⟳ Refresh.</div>`;
  return `
    <p class="lede">${esc(b.description || "")}</p>
    ${accTiles(b.accuracy)}
    <h2 class="sec-title">Today's Matches</h2>
    <div class="sec-sub">${(b.today || []).length} matches</div>
    <div class="group">
      ${(b.today || []).map(tennisCard).join("") || `<div class="empty">No matches listed today.</div>`}
    </div>
    <h2 class="sec-title">Recent Games</h2>
    <div class="group">${(b.recent || []).map(tennisCard).join("") || `<div class="empty">Nothing yet.</div>`}</div>
  `;
}

function statsPage() {
  const b = boards?.boards?.[statsSport];
  const acc = b?.accuracy;
  const row = r => `<tr>
    <td>${esc((r.date || "").slice(5))}</td>
    <td class="strong">${esc(r.matchup)}</td>
    <td>${esc(r.fav_team)} ${pct(r.prob)}%</td>
    <td class="${r.result === "correct" ? "ok" : r.result === "wrong" ? "no" : ""}">${r.result === "correct" ? "✓" : r.result === "wrong" ? "✗" : "–"}</td>
  </tr>`;
  return `
    <h2 class="sec-title">Model Accuracy</h2>
    <div class="sec-sub">Auto-scored as results come in.</div>
    <div class="stat-tabs">
      ${[["cbb", "CBB"], ["nba", "NBA"], ["nfl", "NFL"], ["tennis", "Tennis"]].map(([k, l]) =>
        `<button class="${statsSport === k ? "on" : ""}" data-stats="${k}">${l}</button>`).join("")}
    </div>
    ${accTiles(acc)}
    ${acc ? `
    <div class="panel-card">
      <h3>By Confidence</h3>
      <table class="tbl">
        <tr><th>Tier</th><th>Games</th><th>Accuracy</th></tr>
        ${(acc.by_tier || []).map(t => `<tr><td class="strong">${esc(t.tier)}</td><td>${t.games}</td><td class="${(t.accuracy ?? 0) >= 70 ? "ok" : ""}">${t.accuracy ?? "–"}%</td></tr>`).join("")}
      </table>
    </div>
    <div class="panel-card">
      <h3>By Month</h3>
      <table class="tbl">
        <tr><th>Month</th><th>Games</th><th>Accuracy</th></tr>
        ${(acc.by_month || []).map(t => `<tr><td class="strong">${esc(t.month)}</td><td>${t.games}</td><td>${t.accuracy ?? "–"}%</td></tr>`).join("")}
      </table>
    </div>
    <div class="panel-card">
      <h3>Recent Games</h3>
      <table class="tbl">
        <tr><th>Date</th><th>Matchup</th><th>Pick</th><th></th></tr>
        ${(acc.all_games || []).slice(0, 80).map(row).join("")}
      </table>
    </div>` : ""}
    <div class="panel-card about">
      <h3>About this app</h3>
      <div class="about">
        <h4>Model</h4>
        Margin-based Elo + season form + point differential + roster production,
        blended in logit space with per-sport calibrated weights. Structure mirrors
        SetProb's public model layout.
        <h4>Data</h4>
        <div class="kv">Mode: ${esc(boards?.mode || "—")} · Last update: ${boards?.updated ? esc(new Date(boards.updated).toLocaleString()) : "—"}</div>
        Live mode syncs ESPN results directly on your phone and updates Elo,
        probabilities and accuracy locally. Hosted mode reads daily-published
        boards (includes Kalshi market edge).
        <h4>Refresh</h4>
        Tap ⟳ Refresh to pull the latest results and reslate today's games.
        The model state is stored on your phone, so refreshes are quick after
        the first sync.
        <h4>Disclaimer</h4>
        Independent research tool for personal use. Not affiliated with SetProb,
        ESPN or Kalshi. Probabilities are estimates — not betting advice.
      </div>
    </div>
    <div class="footer">SetProb Model · personal build · 2026.12.17c</div>
  `;
}

/* ------------------------------------------------------------ router */

function route() {
  return (location.hash.replace(/^#/, "") || "cbb").split("/")[0];
}

function render() {
  const tab = route();
  $$("#tabbar a").forEach(a => a.classList.toggle("active", a.dataset.tab === tab));
  const app = $("#app");
  if (tab === "stats") app.innerHTML = statsPage();
  else if (tab === "tennis") app.innerHTML = tennisPage();
  else app.innerHTML = sportPage(["cbb", "nba", "nfl"].includes(tab) ? tab : "cbb");

  $("#nav-date").textContent = S.fmtDate(S.todayET());
  $("#picks-count").textContent = picks.length;
  $("#mode-label").textContent = boards
    ? `${boards.mode === "hosted" ? "Hosted data" : "Live sync"} · updated ${new Date(boards.updated).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
    : "not synced yet";

  bindDynamic();
}

function bindDynamic() {
  $$("[data-toggle]").forEach(el => el.onclick = () => {
    const id = el.dataset.toggle;
    openGames.has(id) ? openGames.delete(id) : openGames.add(id);
    render();
  });
  $$("[data-pick-team]").forEach(el => el.onclick = e => {
    e.stopPropagation();
    const [gid, side] = el.dataset.pickTeam.split(":");
    pickTeam(gid, side);
  });
  $$("[data-pick-tennis]").forEach(el => el.onclick = e => {
    e.stopPropagation();
    const [mid, side] = el.dataset.pickTennis.split(":");
    pickTennis(mid, side);
  });
  $$("[data-stats]").forEach(el => el.onclick = () => {
    statsSport = el.dataset.stats;
    render();
  });
}

function findGame(gid) {
  for (const sport of ["cbb", "nba", "nfl"]) {
    for (const day of boards?.boards?.[sport]?.days || []) {
      const g = day.games.find(x => x.id === gid);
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
  const prob = side === "home" ? g.prob_home : g.prob_away;
  if (isPicked(key)) {
    picks = picks.filter(p => p.key !== key);
    toast("Removed from picks");
    savePicks(); render(); return;
  }
  picks.push({ key, label: team.name, sub: `${pct(prob)}% · ${g.confidence} · ${g.time_et}` });
  toast("Added to picks"); savePicks(); render();
}

function pickTennis(mid, side) {
  const b = boards?.boards?.tennis;
  const m = [...(b?.today || []), ...(b?.recent || [])].find(x => x.id === mid);
  if (!m) return;
  const key = `t:${mid}:${side}`;
  const p = side === "p1" ? m.p1 : m.p2;
  const prob = side === "p1" ? m.prob_p1 : m.prob_p2;
  if (isPicked(key)) {
    picks = picks.filter(p2 => p2.key !== key);
    toast("Removed from picks");
    savePicks(); render(); return;
  }
  picks.push({ key, label: p.name, sub: `${pct(prob)}% · ${m.confidence} · ${m.tournament || ""}` });
  toast("Added to picks"); savePicks(); render();
}

/* ------------------------------------------------------------ refresh */

async function doRefresh(forceLive = false) {
  if (busy) return;
  busy = true;
  const btn = $("#refresh-btn");
  btn.style.opacity = 0.6;
  const overlay = $("#progress-overlay");
  const text = $("#progress-text");
  overlay.classList.add("on");
  try {
    boards = await S.refresh(msg => { text.textContent = msg; }, { forceLive });
    S.saveState();
    render();
    toast(boards.mode === "hosted" ? "Published data loaded" : "Live sync complete");
  } catch (e) {
    console.error(e);
    toast("Sync failed — check your connection and try again");
    if (!boards) showBootError();
  } finally {
    overlay.classList.remove("on");
    btn.style.opacity = 1;
    busy = false;
  }
}

/* ------------------------------------------------------------ boot */

document.addEventListener("DOMContentLoaded", async () => {
  window.addEventListener("hashchange", render);

  $("#picks-btn").onclick = () => {
    $("#picks-sheet").classList.add("open");
    $("#sheet-overlay").classList.add("on");
    renderSheet();
  };
  const closeSheet = () => {
    $("#picks-sheet").classList.remove("open");
    $("#sheet-overlay").classList.remove("on");
  };
  $("#sheet-close").onclick = closeSheet;
  $("#sheet-overlay").onclick = closeSheet;
  $("#refresh-btn").onclick = () => doRefresh(false);


  // long-press refresh = force live sync (skip hosted data)
  let lpTimer;
  $("#refresh-btn").addEventListener("touchstart", () => {
    lpTimer = setTimeout(() => { doRefresh(true); }, 700);
  }, { passive: true });
  $("#refresh-btn").addEventListener("touchend", () => clearTimeout(lpTimer));

  // initial sync: show cached boards instantly if present, then refresh
  try {
    await S.loadSeedIfEmpty();
  } catch (e) { console.warn("seed load failed, will try live sync:", e); }
  let cached = null;
  try { cached = S.buildBoards(); } catch (e) { console.warn("cached boards failed:", e); }
  if (cached && S.state?.sports?.cbb) {
    boards = cached;
    render();
  }
  await doRefresh(false);
  if (!boards) showBootError();
});

function showBootError() {
  const app = $("#app");
  if (!app) return;
  app.innerHTML = `
    <div class="panel-card" style="margin:22px 12px;text-align:center">
      <h3>Couldn't load the model</h3>
      <div class="sec-sub">The app couldn't reach the data feed — a connection hiccup,
      or the site data is still uploading. Your picks and settings are safe.</div>
      <button class="pill primary" id="boot-retry">Try again</button>
      <div class="sec-sub" style="margin-top:10px">If this keeps happening: close every tab
      of this app and reopen it once (that clears the old cached copy).</div>
    </div>`;
  const b = $("#boot-retry");
  if (b) b.onclick = () => location.reload();
}
