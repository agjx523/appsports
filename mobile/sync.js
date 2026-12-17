/* SetProb mobile — data engine.
   Hosted mode: reads daily-published JSON boards from its own origin (data/…).
   Live mode: syncs ESPN scoreboards directly on the phone and runs the model
   incrementally (Elo + aggregates + accuracy) over locally stored state. */
"use strict";

import * as M from "./model.js";

const STORE_KEY = "setprob_mobile_v1";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports";
const PATHS = { cbb: "basketball/mens-college-basketball", nba: "basketball/nba", nfl: "football/nfl" };
const GROUPS = { cbb: "50" };
const TZ = "America/New_York";

export const state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* corrupt -> reseed */ }
  return {};
}

export function saveState() {
  // trim margins to last 25 per team to stay inside localStorage limits
  for (const sport of Object.keys(state?.sports || {})) {
    const agg = state.sports[sport].agg || {};
    for (const t of Object.values(agg)) {
      if (t.margins && t.margins.length > 25) t.margins = t.margins.slice(-25);
    }
  }
  if (state?.history?.records) {
    const recs = Object.entries(state.history.records);
    if (recs.length > 3000) state.history.records = Object.fromEntries(recs.slice(-3000));
  }
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    console.warn("state save failed", e);
    return false;
  }
}

export async function loadSeedIfEmpty() {
  if (state && state.sports && state.sports.cbb) return false;
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const seed = await (await fetch("seed.json")).json();
  // convert tennis seed (matches+form) to incremental form masses
  const t = seed.tennis || {};
  const formWin = {}, formMass = {};
  for (const [pid, f] of Object.entries(t.form || {})) {
    formMass[pid] = 10; formWin[pid] = f * 10;
  }
  seed.tennis = {
    elos: t.elos || {}, formWin, formMass,
    params: t.params || M.SPORT_PARAMS.tennis,
    recent: (t.matches || []).slice(-25),
    lastDecay: (t.matches || []).length ? t.matches[t.matches.length - 1].date_et : seed.generated?.slice(0, 10),
    done: t.done,
  };
  delete seed.tennis.matches;
  Object.assign(state, seed);
  state.applied = {};
  saveState();
  return true;
    } catch (e) {
      lastErr = e;
      await sleep(600 * (attempt + 1));
    }
  }
  throw lastErr;
}

/* ------------------------------------------------------------- utilities */

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function todayET() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function dateET(isoUtc) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(isoUtc));
}

function timeET(isoUtc) {
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(isoUtc));
}

export function fmtDate(d) {
  return new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
export function fmtDateLong(d) {
  return new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

function addDays(d, n) {
  const dt = new Date(d + "T12:00:00");
  dt.setDate(dt.getDate() + n);
  return dt.toISOString().slice(0, 10);
}

async function getJSON(url, tries = 2) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { cache: "no-store" });
      if (r.ok) return await r.json();
    } catch (e) { /* retry */ }
    await sleep(500 * (i + 1));
  }
  return null;
}

/* ---------------------------------------------------- scoreboard parsing */

function parseSide(c) {
  const t = c.team || {};
  const recs = {};
  for (const r of c.records || []) recs[r.type] = r.summary;
  return {
    id: String(t.id), name: t.displayName, short: t.shortDisplayName || t.name,
    abbr: t.abbreviation, logo: (t.logos && t.logos[0] && t.logos[0].href) || null,
    score: c.score, home_away: c.homeAway,
    record: recs.total, record_home: recs.home, record_road: recs.road,
  };
}

function parseGames(payload, sport) {
  const games = [];
  for (const ev of (payload?.events) || []) {
    const season = ev.season || {};
    if (String(season.type?.id ?? season.type) === "1" || season.slug === "preseason") continue;
    const comp = (ev.competitions || [{}])[0];
    const status = ev.status?.type || {};
    const comps = comp.competitors || [];
    if (comps.length !== 2) continue;
    const away = comps.find(c => c.homeAway === "away") || comps[0];
    const home = comps.find(c => c.homeAway === "home") || comps[1];
    const g = {
      id: String(ev.id), sport, date_et: dateET(ev.date), time_et: timeET(ev.date),
      type: "Regular season", state: status.state,
      completed: status.state === "post" || !!status.completed,
      clock: status.displayClock || "", period: status.period || 1,
      detail: status.shortDetail || status.description || "",
      home: parseSide(home), away: parseSide(away),
    };
    if (g.completed) {
      const hs = +g.home.score || 0, as = +g.away.score || 0;
      g.winner = hs > as ? "home" : "away";
      g.margin = Math.abs(hs - as);
    }
    games.push(g);
  }
  return games;
}

function parseTennis(payload, tour) {
  const out = [];
  for (const ev of (payload?.events) || []) {
    for (const gr of ev.groupings || []) {
      for (const comp of gr.competitions || []) {
        const st = comp.status?.type || {};
        const comps = comp.competitors || [];
        if (comps.length !== 2) continue;
        const a0 = comps[0].athlete || {}, a1 = comps[1].athlete || {};
        const sc = c => (c.linescores || []).map(l => String(l.value | 0)).join("-");
        const m = {
          id: String(comp.id), sport: "tennis", tour: tour.toUpperCase(),
          tournament: ev.name || "", draw: gr.grouping?.displayName || "",
          date_et: dateET(comp.date), time_et: timeET(comp.date),
          completed: st.state === "post" || !!st.completed,
          state: st.state || "",
          status: st.shortDetail || st.description,
          note: (comp.notes || []).map(n => n.text).filter(Boolean)[0] || "",
          p1: { id: a0.id ? String(a0.id) : String(comps[0].id), name: a0.displayName || "TBD", country: a0.flag?.alt || "", score: sc(comps[0]), winner: comps[0].winner },
          p2: { id: a1.id ? String(a1.id) : String(comps[1].id), name: a1.displayName || "TBD", country: a1.flag?.alt || "", score: sc(comps[1]), winner: comps[1].winner },
        };
        if (m.completed) m.winner = comps[0].winner ? "p1" : "p2";
        out.push(m);
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------- live sync */

export async function liveSync(progress = () => { }) {
  await loadSeedIfEmpty();
  state.applied = state.applied || {};
  state.history = state.history || { records: {} };
  const today = todayET();

  for (const sport of ["cbb", "nba", "nfl"]) {
    state.sports[sport] = state.sports[sport] || { elos: {}, agg: {}, done: null, params: M.SPORT_PARAMS[sport] };
    const S = state.sports[sport];
    const params = S.params || M.SPORT_PARAMS[sport];
    const dates = [];
    let d = S.done ? addDays(S.done, 1) : addDays(today, -7);
    while (d <= today) { dates.push(d); d = addDays(d, 1); }
    // always refresh today's board even if already done
    if (!dates.includes(today)) dates.push(today);
    // look ahead for upcoming slates (NFL shows the week; others tomorrow's early games)
    const ahead = sport === "nfl" ? 8 : 1;
    for (let i = 1; i <= ahead; i++) dates.push(addDays(today, i));

    const upcoming = [];
    for (let i = 0; i < dates.length; i++) {
      const day = dates[i];
      progress(`Syncing ${sport.toUpperCase()} ${fmtDate(day)} (${i + 1}/${dates.length})…`);
      const params2 = GROUPS[sport] ? `&groups=${GROUPS[sport]}` : "";
      const payload = await getJSON(`${ESPN}/${PATHS[sport]}/scoreboard?dates=${day.replaceAll("-", "")}${params2}`);
      const games = parseGames(payload, sport);
      for (const g of games) {
        if (g.completed) {
          if (state.applied[g.id]) continue;
          const pred = M.predictGame(g, S.agg, S.elos, params, sport, null);
          recordHistory(sport, pred);
          applyResult(S.agg, g);
          M.eloUpdate(S.elos, g, params);
          state.applied[g.id] = 1;
          S.done = day;
        } else {
          upcoming.push(g);
        }
      }
      if (dates[i] <= today) S.done = day;
      await sleep(120);
    }
    S.upcoming = upcoming;
  }

  // tennis: rolling window
  progress("Syncing Tennis…");
  await syncTennis(progress);

  // player values for upcoming teams (cbb/nba)
  progress("Updating team ratings…");
  await fillPlayerValues(progress);

  saveState();
  return buildBoards();
}

function applyResult(agg, g) {
  const sides = [["home", +g.home.score || 0, +g.away.score || 0], ["away", +g.away.score || 0, +g.home.score || 0]];
  for (const [side, mine, opp] of sides) {
    const t = g[side];
    const a = agg[t.id] || (agg[t.id] = {
      id: t.id, name: t.name, abbr: t.abbr, logo: t.logo,
      gp: 0, w: 0, l: 0, h_gp: 0, h_w: 0, h_l: 0, a_gp: 0, a_w: 0, a_l: 0,
      pf: 0, pa: 0, h_pf: 0, h_pa: 0, a_pf: 0, a_pa: 0, margins: [],
    });
    const won = mine > opp;
    a.gp++; a[won ? "w" : "l"]++;
    a.pf += mine; a.pa += opp;
    const pre = side === "home" ? "h" : "a";
    a[pre + "_gp"]++; a[won ? pre + "_w" : pre + "_l"]++;
    a[pre + "_pf"] += mine; a[pre + "_pa"] += opp;
    a.margins.push([g.date_et, mine - opp]);
    const gp = Math.max(a.gp, 1);
    a.ppg = a.pf / gp; a.papg = a.pa / gp; a.margin = (a.pf - a.pa) / gp;
    a.h_ppg = a.h_pf / Math.max(a.h_gp, 1); a.h_papg = a.h_pa / Math.max(a.h_gp, 1);
    a.a_ppg = a.a_pf / Math.max(a.a_gp, 1); a.a_papg = a.a_pa / Math.max(a.a_gp, 1);
  }
}

function recordHistory(sport, p) {
  const key = `${sport}:${p.id}`;
  const isT = !!p.p1;
  const favKey = isT ? (p.fav === "p1" ? "p1" : "p2") : p.fav;
  const favTeam = isT ? (favKey === "p1" ? p.p1.name : p.p2.name)
                      : (favKey === "home" ? p.home.name : p.away.name);
  const matchup = isT ? `${p.p1.name} vs ${p.p2.name}`
                      : `${p.away.abbr || p.away.name} @ ${p.home.abbr || p.home.name}`;
  const e = state.history.records[key] || { sport, date: p.date_et, matchup, type: p.type || "Regular season" };
  e.prob = p.fav_prob; e.confidence = p.confidence; e.fav_team = favTeam;
  e.kalshi_fav = p.market_fav_prob; e.edge = p.edge;
  if (p.completed && p.winner_actual) {
    e.actual = isT ? (p.winner_actual === "p1" ? p.p1.name : p.p2.name)
                   : (p.winner_actual === "home" ? p.home.name : p.away.name);
    e.result = p.winner_actual === favKey ? "correct" : "wrong";
  }
  state.history.records[key] = e;
}

function accuracyReport(sport) {
  const rows = Object.values(state.history.records).filter(r => r.sport === sport);
  const decided = rows.filter(r => r.result === "correct" || r.result === "wrong");
  const pct = sub => sub.length ? Math.round(1000 * sub.filter(r => r.result === "correct").length / sub.length) / 10 : null;
  const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
  const within = n => decided.filter(r => r.date >= daysAgo(n));
  const tier = name => decided.filter(r => r.confidence === name);
  const months = {};
  for (const r of decided) (months[r.date.slice(0, 7)] ||= []).push(r);
  return {
    overall: pct(decided), overall_n: decided.length,
    last7: pct(within(7)), last7_n: within(7).length,
    last30: pct(within(30)), last30_n: within(30).length,
    by_tier: [
      { tier: "Strong (75%+)", games: tier("Strong signal").length, accuracy: pct(tier("Strong signal")) },
      { tier: "Moderate (65 to 74%)", games: tier("Moderate").length, accuracy: pct(tier("Moderate")) },
      { tier: "Low Confidence (under 65%)", games: tier("Low confidence").length, accuracy: pct(tier("Low confidence")) },
    ],
    by_month: Object.entries(months).sort().reverse().map(([month, v]) => ({ month, games: v.length, accuracy: pct(v) })),
    all_games: rows.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 250),
  };
}

async function syncTennis(progress) {
  const today = todayET();
  const T = state.tennis || (state.tennis = { elos: {}, formWin: {}, formMass: {}, recent: [], lastDecay: today, done: null, params: M.SPORT_PARAMS.tennis });
  const params = T.params || M.SPORT_PARAMS.tennis;

  // decay form masses since last sync
  const lastDecay = T.lastDecay || today;
  const gap = Math.round((Date.parse(today + "T12:00:00") - Date.parse(lastDecay + "T12:00:00")) / 86400000);
  if (gap > 0) {
    const f = Math.pow(0.5, gap / 30);
    for (const pid of Object.keys(T.formMass)) {
      T.formMass[pid] *= f; T.formWin[pid] = (T.formWin[pid] || 0) * f;
    }
    T.lastDecay = today;
  }

  const days = [];
  let d = T.done ? addDays(T.done, 1) : addDays(today, -3);
  while (d <= today) { days.push(d); d = addDays(d, 1); }
  if (!days.includes(today)) days.push(today);

  const upcoming = [];
  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    progress(`Syncing Tennis ${fmtDate(day)} (${i + 1}/${days.length})…`);
    for (const tour of ["atp", "wta"]) {
      const payload = await getJSON(`${ESPN}/tennis/${tour}/scoreboard?dates=${day.replaceAll("-", "")}`);
      for (const m of parseTennis(payload, tour)) {
        if (m.completed && m.winner && (m.p1.id && m.p2.id)) {
          if (state.applied[m.id]) continue;
          // update form + elo
          for (const side of ["p1", "p2"]) {
            const pid = m[side].id;
            T.formMass[pid] = (T.formMass[pid] || 0) + 1;
            if (m.winner === side) T.formWin[pid] = (T.formWin[pid] || 0) + 1;
          }
          const r1 = T.elos[m.p1.id] ?? params.elo_init, r2 = T.elos[m.p2.id] ?? params.elo_init;
          const exp1 = 1 / (1 + Math.pow(10, -((r1 - r2) / 400)));
          const res1 = m.winner === "p1" ? 1 : 0;
          const delta = params.k * (res1 - exp1);
          T.elos[m.p1.id] = r1 + delta; T.elos[m.p2.id] = r2 - delta;
          state.applied[m.id] = 1;
          T.recent = [...T.recent.filter(x => x.id !== m.id), m].slice(-25);
          const pred = predictTennisWith(T, m, params);
          recordHistory("tennis", pred);
          T.done = day;
        } else if (!m.completed && (m.p1.id || m.p2.id)) {
          upcoming.push(m);
        }
      }
      await sleep(120);
    }
    T.done = day;
  }
  T.upcoming = upcoming;
}

function tennisFormMap(T) {
  const out = {};
  for (const pid of Object.keys(T.formMass)) {
    const mass = T.formMass[pid];
    if (mass > 0.2) out[pid] = (T.formWin[pid] || 0) / mass;
  }
  return out;
}

function predictTennisWith(T, m, params) {
  return M.predictTennis(m, T.elos, tennisFormMap(T), params);
}

async function fillPlayerValues(progress) {
  state.pv = state.pv || {};
  const teams = new Set();
  for (const sport of ["cbb", "nba"]) {
    for (const g of state.sports[sport]?.upcoming || []) {
      teams.add(sport + ":" + g.home.id); teams.add(sport + ":" + g.away.id);
    }
  }
  let i = 0;
  for (const key of teams) {
    const [sport, tid] = key.split(":");
    const cached = state.pv[key];
    if (cached && Date.now() - (cached.ts || 0) < 12 * 3600e3) continue;
    i++;
    progress(`Team ratings ${i}/${teams.size}…`);
    const stats = await getJSON(`${ESPN}/${PATHS[sport]}/teams/${tid}/statistics`);
    const rating = M.playerValueFromTeamStats(stats, sport);
    const injuries = [];
    const ros = await getJSON(`${ESPN}/${PATHS[sport]}/teams/${tid}/roster`);
    for (const a of (ros?.athletes || []).flatMap(x => x.items || [x])) {
      const inj = a.injuries || [];
      if (inj.length && injuries.length < 4) {
        injuries.push({ name: a.displayName, status: inj[0].status || inj[0].details?.type || "" });
      }
    }
    if (rating != null) state.pv[key] = { rating, injuries, ts: Date.now() };
    await sleep(120);
  }
}

function pvFor(sport, tid) {
  const c = state.pv?.[sport + ":" + tid];
  return c ? { rating: c.rating, injuries: c.injuries || [] } : null;
}

/* ----------------------------------------------------------- board build */

export function buildBoards() {
  if (!state || !state.sports) return null;
  const today = todayET();
  const out = { updated: new Date().toISOString(), mode: "live", boards: {} };
  for (const sport of ["cbb", "nba", "nfl"]) {
    const S = state.sports[sport];
    const params = S.params || M.SPORT_PARAMS[sport];
    const pv = {};
    for (const g of S.upcoming || []) {
      pv[g.home.id] = pvFor(sport, g.home.id) || pv[g.home.id];
      pv[g.away.id] = pvFor(sport, g.away.id) || pv[g.away.id];
    }
    const preds = (S.upcoming || []).map(g => M.predictGame(g, S.agg, S.elos, params, sport, pv));
    // include future days for the NFL week window
    const days = {};
    for (const p of preds) (days[p.date_et] ||= []).push(p);
    const dayList = Object.keys(days).sort().map(d => ({ date: d, games: days[d].sort((a, b) => a.time_et.localeCompare(b.time_et)) }));
    out.boards[sport] = {
      sport, label: { cbb: "College Basketball", nba: "NBA", nfl: "NFL" }[sport],
      description: DESCRIPTIONS[sport], updated: out.updated,
      accuracy: accuracyReport(sport), days: dayList,
    };
  }
  const T = state.tennis;
  const tPreds = (T.upcoming || []).map(m => predictTennisWith(T, m, T.params || M.SPORT_PARAMS.tennis));
  const recent = (T.recent || []).slice().reverse().map(m => predictTennisWith(T, m, T.params || M.SPORT_PARAMS.tennis));
  out.boards.tennis = {
    sport: "tennis", label: "Tennis", description: DESCRIPTIONS.tennis, updated: out.updated,
    accuracy: accuracyReport("tennis"), today: tPreds, recent,
  };
  return out;
}

const DESCRIPTIONS = {
  cbb: "Win probabilities for every NCAA Division I men's college basketball game, powered by a margin based Elo model and recent scoring form.",
  nba: "Win probabilities for every NBA game, powered by a multi-factor statistical model (Elo, season form, scoring margin and roster production).",
  nfl: "Win probabilities for every NFL game, powered by a multi-factor statistical model (Elo, season form, recent form and scoring margin).",
  tennis: "Win probabilities for every ATP, WTA and Challenger match, powered by a multi-factor statistical model (rolling Elo and recent form).",
};

/* ------------------------------------------------------- live snapshot */

export function pregameProbFor(g) {
  const S = state.sports?.[g.sport];
  if (!S) return 0.5;
  const p = M.predictGame(g, S.agg, S.elos, S.params || M.SPORT_PARAMS[g.sport], g.sport,
                          pvFor(g.sport, g.home.id) || pvFor(g.sport, g.away.id) ? {
                            [g.home.id]: pvFor(g.sport, g.home.id),
                            [g.away.id]: pvFor(g.sport, g.away.id),
                          } : null);
  return p.prob_home;
}

export function pregameTennis(m) {
  const T = state.tennis;
  if (!T) return 0.5;
  return M.predictTennis(m, T.elos, tennisFormMap(T), T.params || M.SPORT_PARAMS.tennis).prob_p1;
}

export async function liveSnapshot() {
  await loadSeedIfEmpty();
  const today = todayET();
  const rows = [];
  for (const sport of ["cbb", "nba", "nfl"]) {
    const params2 = GROUPS[sport] ? `&groups=${GROUPS[sport]}` : "";
    const payload = await getJSON(`${ESPN}/${PATHS[sport]}/scoreboard?dates=${today.replaceAll("-", "")}${params2}`);
    for (const g of parseGames(payload, sport)) {
      if (g.state !== "in" || g.completed) continue;
      rows.push({ ...g, pregameHomeProb: pregameProbFor(g) });
    }
    await sleep(150);
  }
  for (const tour of ["atp", "wta"]) {
    const payload = await getJSON(`${ESPN}/tennis/${tour}/scoreboard?dates=${today.replaceAll("-", "")}`);
    for (const m of parseTennis(payload, tour)) {
      if (m.state !== "in" || m.completed) continue;
      rows.push({ ...m, pregameP1Prob: pregameTennis(m) });
    }
    await sleep(150);
  }
  return rows;
}

/* --------------------------------------------------------- hosted boards */

export async function hostedBoards() {
  try {
    // boards may sit next to the app (hosted root) or one level up (app in /app/)
    const tryGet = async name => (await getJSON(`data/${name}`, 1)) || (await getJSON(`../data/${name}`, 1));
    const meta = await tryGet("meta.json");
    if (!meta?.updated) return null;
    const boards = {};
    for (const sport of ["cbb", "nba", "nfl", "tennis"]) {
      const b = await tryGet(`${sport}.json`);
      if (!b) return null;
      b.mode = "hosted";
      boards[sport] = b;
    }
    return { updated: meta.updated, mode: "hosted", boards };
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------- sync flow */

export async function refresh(progress = () => { }, { forceLive = false } = {}) {
  if (!forceLive) {
    progress("Checking for published data…");
    const hosted = await hostedBoards();
    if (hosted) {
      // only trust hosted data if updated within the last 26 hours
      const age = Date.now() - Date.parse(hosted.updated);
      if (age < 26 * 3600e3) return hosted;
    }
  }
  progress("Syncing live results…");
  return liveSync(progress);
}
