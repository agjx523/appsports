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
    <div class="footer">SetProb Model · personal build · 2026.12.17b</div>
  `;
}

/* ------------------------------------------------------------ alerts (live monitor) */

const LP = await import("./liveprob.js");

let alertPrefs = JSON.parse(localStorage.getItem("setprob_alert_prefs") || "null")
  || { ...LP.DEFAULT_PREFS };
let notified = JSON.parse(localStorage.getItem("setprob_alert_notified") || "{}");
let pollTimer = null, countdownTimer = null, nextTickAt = 0, wakeLock = null;
let liveCache = { rows: [], at: 0, error: false };

function saveAlertPrefs() {
  localStorage.setItem("setprob_alert_prefs", JSON.stringify(alertPrefs));
}

/* sound: two-tone beep, unlocked by first user tap (iOS rule) */
let audioCtx = null;
function unlockAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
}
document.addEventListener("touchstart", unlockAudio, { once: true, passive: true });
document.addEventListener("click", unlockAudio, { once: true });

function beep() {
  if (!alertPrefs.sound || !audioCtx) return;
  const t0 = audioCtx.currentTime;
  [[880, 0], [660, 0.18]].forEach(([freq, off]) => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(0.001, t0 + off);
    g.gain.exponentialRampToValueAtTime(0.25, t0 + off + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.16);
    o.connect(g).connect(audioCtx.destination);
    o.start(t0 + off); o.stop(t0 + off + 0.18);
  });
}

function fireNotification(title, body) {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body, icon: "icon-180.png", badge: "icon-180.png" });
    }
  } catch (e) { /* iOS quirks */ }
}

function armNotifications() {
  if (typeof Notification === "undefined") {
    toast("Notifications aren't supported here — the tab will still alert visually + sound");
    return;
  }
  Notification.requestPermission().then(p => {
    toast(p === "granted" ? "Notifications on — alerts fire while the app is open"
                          : "Notifications denied — visual + sound alerts still work");
  });
}

function evaluateRows(rows) {
  const out = [];
  for (const g of rows) {
    if (g.sport === "tennis") {
      const favP1 = (g.pregameP1Prob ?? 0.5) >= 0.5;
      const p = Math.max(g.pregameP1Prob ?? 0.5, 1 - (g.pregameP1Prob ?? 0.5));
      const close = LP.tennisCloseToEnding(g);
      const ev = {
        favName: favP1 ? g.p1.name : g.p2.name,
        dogName: favP1 ? g.p2.name : g.p1.name,
        favScore: favP1 ? g.p1.score : g.p2.score,
        dogScore: favP1 ? g.p2.score : g.p1.score,
        p, odds: LP.americanOdds(p),
        chips: { oddsOk: p >= 0.909, probOk: p >= alertPrefs.prob, clockOk: close },
        qualifies: p >= 0.909 && p >= alertPrefs.prob && close,
        approaching: p >= 0.80 && !close,
        clockLabel: `${g.tour} · ${g.p1.score || "0-0"} sets · ${g.status || "live"}`,
        margin: 0,
      };
      out.push({ g, ev, tennis: true });
      continue;
    }
    const clock = LP.gameClock(g.sport, g.period, g.clock);
    const liveProb = LP.liveWinProb(g.sport, +g.home.score, +g.away.score,
                                    clock.secondsLeft, clock.totalSec, g.pregameHomeProb);
    const row = {
      ...g, ...clock, liveProb,
      isLate: clock.isLate, ot: clock.ot,
    };
    out.push({ g: row, ev: LP.evaluate({ ...row, period: g.period }, alertPrefs) });
  }
  return out;
}

async function tickAlerts() {
  try {
    const rows = await S.liveSnapshot();
    liveCache = { rows, at: Date.now(), error: false };
  } catch (e) {
    liveCache = { ...liveCache, at: Date.now(), error: true };
  }
  const evaluated = evaluateRows(liveCache.rows);
  // fire alerts for newly qualifying games
  const seen = {};
  for (const { g, ev } of evaluated) {
    if (!ev.qualifies) continue;
    const key = g.id;
    seen[key] = 1;
    if (!notified[key]) {
      notified[key] = Date.now();
      beep();
      fireNotification(`🔒 ${ev.favName} — ${Math.round(ev.p * 100)}% lock`,
        `${ev.favScore}–${ev.dogScore} · ${ev.clockLabel} · model odds ${ev.odds}`);
      toast(`🔒 ALERT: ${ev.favName} ${Math.round(ev.p * 100)}% · ${ev.clockLabel}`);
    }
  }
  // prune old notification marks (keep only currently live)
  const pruned = {};
  for (const k of Object.keys(seen)) pruned[k] = notified[k];
  notified = pruned;
  localStorage.setItem("setprob_alert_notified", JSON.stringify(notified));
  if (route() === "alerts") render();
}

function alertsPage() {
  const evaluated = evaluateRows(liveCache.rows);
  const alerts = evaluated.filter(x => x.ev.qualifies);
  const watching = evaluated.filter(x => !x.ev.qualifies && x.ev.approaching);
  const live = evaluated.filter(x => !x.ev.qualifies && !x.ev.approaching);

  // on deck: upcoming today with big pregame fav
  const deck = [];
  for (const sport of ["cbb", "nba", "nfl"]) {
    for (const day of boards?.boards?.[sport]?.days || []) {
      if (day.date !== S.todayET()) continue;
      for (const g of day.games) {
        const favHome = g.prob_home >= 0.5;
        const p = favHome ? g.prob_home : g.prob_away;
        if (p >= 0.80) deck.push({
          sport, time: g.time_et, p,
          fav: favHome ? g.home.name : g.away.name,
          dog: favHome ? g.away.name : g.home.name,
          odds: LP.americanOdds(p),
        });
      }
    }
  }
  deck.sort((a, b) => b.p - a.p);

  const statusLine = liveCache.error
    ? `<span style="color:var(--red)">last sync failed — retrying…</span>`
    : liveCache.at
      ? `checked ${new Date(liveCache.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`
      : "not checked yet";

  const gameCard = ({ g, ev }, kind) => `
    <div class="alert-card ${kind}">
      <div class="ac-top">
        <div>
          <span class="ac-fav">${esc(ev.favName)}</span>
          <span class="ac-score">${esc(ev.favScore)}–${esc(ev.dogScore)}</span>
          <span class="ac-dog">vs ${esc(ev.dogName)}</span>
        </div>
        <div class="ac-clock">${esc(ev.clockLabel)}</div>
      </div>
      <div class="ac-bar"><span style="width:${Math.round(ev.p * 100)}%"></span>
        <b>${Math.round(ev.p * 100)}%</b></div>
      <div class="ac-chips">
        <span class="chip ${ev.chips.probOk ? "strong" : ""}">P ≥ ${Math.round(alertPrefs.prob * 100)}% ${ev.chips.probOk ? "✓" : "·" + Math.round(ev.p * 100) + "%"}</span>
        <span class="chip ${ev.chips.oddsOk ? "strong" : ""}">Odds ${esc(ev.odds)} (−1000 ✓)</span>
        <span class="chip ${ev.chips.clockOk ? "strong" : ""}">≤ ${alertPrefs.clockMin}:00 late ${ev.chips.clockOk ? "✓" : "·" + esc(ev.clockLabel.split(" · ")[0])}</span>
      </div>
    </div>`;

  return `
    <h2 class="sec-title">🔔 Live Alerts</h2>
    <div class="sec-sub">
      Auto-detecting close-out locks: <b>≥${Math.round(alertPrefs.prob * 100)}% live win prob</b> ·
      odds worse than <b>−1000</b> · <b>≤${alertPrefs.clockMin}:00</b> left in the 4th / 2nd half / deciding set.<br>
      <span style="color:var(--faint)">Live model refreshes every 30s · ${statusLine} · odds are model-implied</span>
    </div>

    <div class="alert-settings">
      <label>Prob
        <select id="pref-prob">
          ${[0.90, 0.92, 0.94, 0.96].map(v => `<option value="${v}" ${alertPrefs.prob === v ? "selected" : ""}>${Math.round(v * 100)}%</option>`).join("")}
        </select>
      </label>
      <label>Clock
        <select id="pref-clock">
          ${[3, 4, 5, 8].map(v => `<option value="${v}" ${alertPrefs.clockMin === v ? "selected" : ""}>≤${v} min</option>`).join("")}
        </select>
      </label>
      <button class="pill ${alertPrefs.sound ? "primary" : ""}" id="pref-sound">${alertPrefs.sound ? "🔊 Sound on" : "🔇 Sound off"}</button>
      <button class="pill" id="pref-notify">🔔 Notify</button>
    </div>

    <h2 class="sec-title" style="font-size:16px">🔒 Locks now</h2>
    ${alerts.length
      ? alerts.map(x => gameCard(x, "lock")).join("")
      : `<div class="empty" style="padding:18px">No games qualify right now — alerts fire automatically when one does.</div>`}

    ${watching.length ? `
      <h2 class="sec-title" style="font-size:16px">👀 Approaching</h2>
      ${watching.map(x => gameCard(x, "watch")).join("")}` : ""}

    ${live.length ? `
      <h2 class="sec-title" style="font-size:16px">All live games</h2>
      <div class="group">${live.map(x => {
        const ev = x.ev;
        return `<div class="mini-live">
          <span class="ml-score">${esc(ev.favScore)}–${esc(ev.dogScore)}</span>
          <span class="ml-names">${esc(ev.favName)} / ${esc(ev.dogName)}</span>
          <span class="ml-p">${Math.round(ev.p * 100)}%</span>
          <span class="ml-clock">${esc(ev.clockLabel)}</span>
        </div>`;
      }).join("")}</div>` : ""}

    ${deck.length ? `
      <h2 class="sec-title" style="font-size:16px">On deck today</h2>
      <div class="sec-sub">Big pregame favorites — these arm automatically once they're live and late.</div>
      <div class="group">${deck.map(d => `
        <div class="mini-live">
          <span class="ml-p">${Math.round(d.p * 100)}%</span>
          <span class="ml-names">${esc(d.fav)} over ${esc(d.dog)}</span>
          <span class="ml-clock">${esc(d.time)} · ${esc(d.odds)}</span>
        </div>`).join("")}
      </div>` : ""}

    <div class="panel-card about" style="margin-top:14px">
      <h3>How alerts work</h3>
      <div class="about">
        <b>Live win probability</b> = current score margin + your model's expected
        remaining margin (from pregame Elo/form), with noise growing with the time
        left. At 0:00 it equals the actual result — at tip-off it equals the
        pregame model. <b>Odds</b> are model-implied American odds (web apps can't
        read live sportsbook prices); −1000 ≈ 91% — your ≥94% rule is stricter.
        <h4>Notifications</h4>
        iOS fires these while the app is open (or just backgrounded). True
        push-while-closed would need a server — so keep this tab open during
        games and let the sound do its job. <b>Screen Wake Lock</b> is requested
        on this tab to keep the phone awake while monitoring.
      </div>
    </div>
    <div class="footer">SetProb Model · personal build · 2026.12.17b</div>
  `;
}

function startPolling() {
  stopPolling();
  tickAlerts();
  pollTimer = setInterval(tickAlerts, 30000);
  nextTickAt = Date.now() + 30000;
  countdownTimer = setInterval(() => {
    const el = $("#poll-countdown");
    if (el) el.textContent = `${Math.max(0, Math.ceil((nextTickAt - Date.now()) / 1000))}s`;
    if (Date.now() > nextTickAt) nextTickAt = Date.now() + 30000;
  }, 1000);
  try {
    if (navigator.wakeLock && !wakeLock) {
      navigator.wakeLock.request("screen").then(l => { wakeLock = l; }).catch(() => {});
    }
  } catch (e) {}
}

function stopPolling() {
  clearInterval(pollTimer); clearInterval(countdownTimer);
  pollTimer = countdownTimer = null;
  if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; }
}

function bindAlertControls() {
  const p = $("#pref-prob"), c = $("#pref-clock");
  if (p) p.onchange = () => { alertPrefs.prob = +p.value; saveAlertPrefs(); render(); };
  if (c) c.onchange = () => { alertPrefs.clockMin = +c.value; saveAlertPrefs(); render(); };
  const s = $("#pref-sound");
  if (s) s.onclick = () => {
    alertPrefs.sound = !alertPrefs.sound;
    saveAlertPrefs(); render();
    if (alertPrefs.sound) { unlockAudio(); beep(); }
  };
  const n = $("#pref-notify");
  if (n) n.onclick = armNotifications;
}

/* ------------------------------------------------------------ router */

function route() {
  return (location.hash.replace(/^#/, "") || "cbb").split("/")[0];
}

function render() {
  const tab = route();
  $$("#tabbar a").forEach(a => a.classList.toggle("active", a.dataset.tab === tab));
  const app = $("#app");
  if (tab === "stats") { stopPolling(); app.innerHTML = statsPage(); }
  else if (tab === "alerts") { app.innerHTML = alertsPage(); bindAlertControls(); startPolling(); }
  else if (tab === "tennis") { stopPolling(); app.innerHTML = tennisPage(); }
  else { stopPolling(); app.innerHTML = sportPage(["cbb", "nba", "nfl"].includes(tab) ? tab : "cbb"); }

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

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPolling();
    else if (route() === "alerts") startPolling();
  });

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
