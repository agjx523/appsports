/* SetProb mobile — JS port of the calibrated model (core/model.py).
   Structure: margin-based Elo + form / point-diff / player-value sub-models,
   blended in logit space with per-sport calibrated weights & temperature. */
"use strict";

export const SPORT_PARAMS = {
  cbb:    { k: 30.0, hca: 75.0, hca_margin: 4.5, margin_scale: 10.5, elo_init: 1500.0,
            form_mix: 0.55, form_scale_mul: 1.0, pd_scale_mul: 0.7, temp: 1.4 },
  nba:    { k: 22.0, hca: 65.0, hca_margin: 2.0, margin_scale: 11.5, elo_init: 1500.0,
            form_mix: 0.55, form_scale_mul: 1.0, pd_scale_mul: 0.7, temp: 0.9 },
  nfl:    { k: 20.0, hca: 52.0, hca_margin: 3.0, margin_scale: 13.5, elo_init: 1500.0,
            form_mix: 0.55, form_scale_mul: 1.0, pd_scale_mul: 0.7, temp: 1.3 },
  tennis: { k: 26.0, hca: 0.0, hca_margin: 0.0, margin_scale: 1.0, elo_init: 1500.0 },
};

export const WEIGHTS = {
  cbb:    { elo: .28, form: .20, point_diff: .14, player_value: .14, offense: .12, defense: .12 },
  nba:    { elo: .30, form: .22, point_diff: .18, player_value: .30 },
  nfl:    { elo: .32, form: .22, recent: .24, point_diff: .22 },
  tennis: { elo: .55, form: .45 },
};

export const logistic = x => 1 / (1 + Math.exp(-x));
export const logit = p => { p = Math.min(Math.max(p, 1e-4), 1 - 1e-4); return Math.log(p / (1 - p)); };
export const marginToProb = (margin, scale) => logistic(margin / scale);

export function confidence(pFav) {
  if (pFav >= 0.75) return "Strong signal";
  if (pFav >= 0.65) return "Moderate";
  return "Low confidence";
}

/* ------------------------------------------------------------------ Elo */

export function eloUpdate(ratings, game, params) {
  const { k, hca, elo_init } = params;
  const h = game.home.id, a = game.away.id;
  const rh = ratings[h] ?? elo_init, ra = ratings[a] ?? elo_init;
  const expH = 1 / (1 + Math.pow(10, -(((rh + hca) - ra) / 400)));
  const result = game.winner === "home" ? 1 : 0;
  const margin = Math.max(game.margin || 1, 1);
  const eloDiff = (rh + hca) - ra;
  const mult = Math.log(margin + 1) * (2.2 / (Math.abs(eloDiff) * 0.001 + 2.2));
  const delta = k * mult * (result - expH);
  ratings[h] = rh + delta;
  ratings[a] = ra - delta;
}

/* -------------------------------------------------- form / point helpers */

export function recencyMargins(margins, halflife = 5) {
  if (!margins || !margins.length) return 0;
  const n = margins.length;
  let wsum = 0, vsum = 0;
  for (let i = 0; i < n; i++) {
    const age = n - 1 - i;
    const w = Math.pow(0.5, age / halflife);
    wsum += w; vsum += w * margins[i];
  }
  return vsum / Math.max(wsum, 1e-9);
}

export const teamForm = (agg, halflife = 5) =>
  recencyMargins((agg?.margins || []).map(m => m[1]), halflife);

export function teamRecent(agg, n = 5) {
  const ms = (agg?.margins || []).slice(-n).map(m => m[1]);
  return ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0;
}

function marginWords(m) {
  m = Math.round(m);
  if (Math.abs(m) < 1) return "Even";
  return m > 0 ? `Wins by ${Math.abs(m)} a game` : `Loses by ${Math.abs(m)} a game`;
}

export function fallbackRating(agg) {
  if (!agg || !agg.gp) return 20;
  const wr = (agg.w || 0) / Math.max(agg.gp, 1);
  const margin = ((agg.pf || 0) - (agg.pa || 0)) / Math.max(agg.gp, 1);
  return Math.min(Math.max(20 + wr * 12 + margin * 0.45, 5), 40);
}

/* -------------------------------------------------------------- blending */

export function blend(parts, weights) {
  let acc = 0, wsum = 0;
  for (const [name, p] of Object.entries(parts)) {
    const w = weights[name];
    if (w && p != null) { acc += w * logit(p); wsum += w; }
  }
  return wsum === 0 ? 0.5 : logistic(acc / wsum);
}

/* ------------------------------------------------------- game prediction */

export function predictGame(game, agg, elos, params, sport, playerValues = null) {
  const h = game.home, a = game.away;
  const ha = agg[h.id], aa = agg[a.id];
  const scale = params.margin_scale;
  const hcaPts = params.hca_margin;
  const pv = playerValues || {};

  const parts = {}, detail = {};

  // ELO
  const rh = elos[h.id] ?? params.elo_init, ra = elos[a.id] ?? params.elo_init;
  const pElo = 1 / (1 + Math.pow(10, -(((rh + params.hca) - ra) / 400)));
  parts.elo = pElo;
  detail.elo = { away: +(1 - pElo).toFixed(4), home: +pElo.toFixed(4),
                 ratings: { home: Math.round(rh), away: Math.round(ra) } };

  // SEASON FORM
  const fh = teamForm(ha), fa = teamForm(aa);
  const hm0 = ha ? (ha.pf - ha.pa) / Math.max(ha.gp, 1) : 0;
  const am0 = aa ? (aa.pf - aa.pa) / Math.max(aa.gp, 1) : 0;
  const mix = params.form_mix ?? 0.55;
  const mForm = mix * (fh - fa) + (1 - mix) * (hm0 - am0) + hcaPts;
  const pForm = marginToProb(mForm, scale * (params.form_scale_mul ?? 1));
  parts.form = pForm;
  detail.form = { away: +(1 - pForm).toFixed(4), home: +pForm.toFixed(4), margin: +mForm.toFixed(1) };

  // POINT DIFF
  const mPd = hm0 - am0 + hcaPts;
  const pPd = marginToProb(mPd, scale * (params.pd_scale_mul ?? 0.85));
  parts.point_diff = pPd;
  detail.point_diff = { away: +(1 - pPd).toFixed(4), home: +pPd.toFixed(4),
                        text: { home: marginWords(hm0), away: marginWords(am0) } };

  // RECENT FORM (NFL)
  if (sport === "nfl") {
    const rh5 = teamRecent(ha), ra5 = teamRecent(aa);
    const mRec = rh5 - ra5 + hcaPts;
    const pRec = marginToProb(mRec, scale * 0.9);
    parts.recent = pRec;
    detail.recent = { away: +(1 - pRec).toFixed(4), home: +pRec.toFixed(4),
                      last5: { home: +rh5.toFixed(1), away: +ra5.toFixed(1) } };
  }

  // PLAYER VALUE
  if (sport === "cbb" || sport === "nba") {
    let prH = pv[h.id]?.rating ?? fallbackRating(ha);
    let prA = pv[a.id]?.rating ?? fallbackRating(aa);
    const pPv = logistic((prH - prA) / 6.5);
    parts.player_value = pPv;
    detail.player_value = { away: +(1 - pPv).toFixed(4), home: +pPv.toFixed(4),
      ratings: { home: Math.round(prH), away: Math.round(prA) },
      injuries: { home: pv[h.id]?.injuries || [], away: pv[a.id]?.injuries || [] } };
  }

  // OFFENSE / DEFENSE (CBB)
  if (sport === "cbb") {
    const hpf = ha ? ha.pf / Math.max(ha.gp, 1) : 0, apa = aa ? aa.pa / Math.max(aa.gp, 1) : 0;
    const hapg = aa ? aa.pf / Math.max(aa.gp, 1) : 0, hpa = ha ? ha.pa / Math.max(ha.gp, 1) : 0;
    const mOff = ((hpf - apa) - (hapg - hpa)) / 2;
    const pOff = marginToProb(mOff, scale * 0.8);
    parts.offense = pOff;
    detail.offense = { away: +(1 - pOff).toFixed(4), home: +pOff.toFixed(4),
      text: { home: `${hpf.toFixed(0)} scored`, away: `${hapg.toFixed(0)} scored` } };
    const mDef = ((apa - hpa) + (hapg - hpf)) / 2;
    const pDef = marginToProb(mDef, scale * 0.8);
    parts.defense = pDef;
    detail.defense = { away: +(1 - pDef).toFixed(4), home: +pDef.toFixed(4),
      text: { home: `${hpa.toFixed(0)} allowed`, away: `${apa.toFixed(0)} allowed` } };
  }

  let pHome = blend(parts, WEIGHTS[sport]);
  pHome = logistic(logit(pHome) * (params.temp ?? 1));
  pHome = Math.min(Math.max(pHome, 0.01), 0.99);

  const k = game.kalshi || null;
  const marketHome = k ? k.home : null;
  const favSide = pHome >= 0.5 ? "home" : "away";
  const favProb = favSide === "home" ? pHome : 1 - pHome;
  let sameSide = null, marketFav = null, edge = null, marketNote = null;
  if (marketHome != null) {
    const mkSide = marketHome >= 0.5 ? "home" : "away";
    marketFav = mkSide === "home" ? marketHome : 1 - marketHome;
    sameSide = mkSide === favSide;
    edge = Math.round((favProb - marketFav) * 100);
    marketNote = sameSide ? "Market agrees" : "Market disagrees";
  }

  return {
    id: game.id, sport, date_et: game.date_et, time_et: game.time_et,
    type: game.type || "Regular season", completed: !!game.completed,
    home: h, away: a,
    score: game.completed ? { home: h.score, away: a.score } : null,
    winner_actual: game.winner || null,
    prob_home: +pHome.toFixed(4), prob_away: +(1 - pHome).toFixed(4),
    fav: favSide, fav_prob: +favProb.toFixed(4),
    confidence: confidence(favProb),
    detail, kalshi: k,
    market_fav_prob: marketFav != null ? +marketFav.toFixed(4) : null,
    edge, market_note: marketNote,
  };
}

/* ----------------------------------------------------- tennis prediction */

export function predictTennis(match, ratings, form, params) {
  const p1 = match.p1, p2 = match.p2;
  const r1 = ratings[p1.id] ?? params.elo_init, r2 = ratings[p2.id] ?? params.elo_init;
  const pElo = 1 / (1 + Math.pow(10, -((r1 - r2) / 400)));
  const f1 = form[p1.id] ?? 0.5, f2 = form[p2.id] ?? 0.5;
  const pForm = logistic((f1 - f2) * 3.2);
  let p1Prob = blend({ elo: pElo, form: pForm }, WEIGHTS.tennis);
  p1Prob = Math.min(Math.max(p1Prob, 0.02), 0.98);
  const fav = p1Prob >= 0.5 ? "p1" : "p2";
  const favProb = fav === "p1" ? p1Prob : 1 - p1Prob;
  return {
    id: match.id, sport: "tennis", date_et: match.date_et, time_et: match.time_et,
    tournament: match.tournament, draw: match.draw, tour: match.tour,
    completed: !!match.completed, status: match.status, note: match.note,
    p1, p2, winner_actual: match.winner || null,
    prob_p1: +p1Prob.toFixed(4), prob_p2: +(1 - p1Prob).toFixed(4),
    fav, fav_prob: +favProb.toFixed(4), confidence: confidence(favProb),
    detail: {
      elo: { p1: +pElo.toFixed(4), p2: +(1 - pElo).toFixed(4),
             ratings: { p1: Math.round(r1), p2: Math.round(r2) } },
      form: { p1: +pForm.toFixed(4), p2: +(1 - pForm).toFixed(4),
              recent: { p1: +f1.toFixed(3), p2: +f2.toFixed(3) } },
    },
    kalshi: null, market_fav_prob: null, edge: null, market_note: null,
  };
}

export function tennisRecentForm(matches, halflifeDays = 30) {
  const wins = {}, games = {};
  const today = Date.now();
  for (const m of matches) {
    if (!m.completed || !m.winner) continue;
    const d = Date.parse((m.date_et || "") + "T12:00:00");
    const age = (today - d) / 86400000;
    const w = Math.pow(0.5, age / halflifeDays);
    for (const side of ["p1", "p2"]) {
      const pid = m[side]?.id;
      if (!pid) continue;
      games[pid] = (games[pid] || 0) + w;
      if (m.winner === side) wins[pid] = (wins[pid] || 0) + w;
    }
  }
  const out = {};
  for (const pid of Object.keys(games)) {
    if (games[pid] > 0.2) out[pid] = (wins[pid] || 0) / games[pid];
  }
  return out;
}

/* -------------------------------------------------------- player value */

const TEAM_FACTORS = [
  [["avgPoints"], 1.6, 1, { cbb: 72, nba: 112 }, { cbb: 12, nba: 8 }],
  [["avgRebounds", "totalRebounds"], 0.9, 1, { cbb: 35, nba: 43 }, { cbb: 6, nba: 5 }],
  [["avgAssists", "assists"], 0.9, 1, { cbb: 13, nba: 25 }, { cbb: 4, nba: 4 }],
  [["fieldGoalPct"], 1.3, 1, { cbb: 0.44, nba: 0.465 }, { cbb: 0.07, nba: 0.035 }],
  [["threePointFieldGoalPct"], 1.0, 1, { cbb: 0.34, nba: 0.36 }, { cbb: 0.05, nba: 0.03 }],
  [["freeThrowPct"], 0.6, 1, { cbb: 0.71, nba: 0.78 }, { cbb: 0.09, nba: 0.05 }],
  [["avgTurnovers", "turnovers"], 0.9, -1, { cbb: 13, nba: 14 }, { cbb: 3, nba: 2.5 }],
  [["avgSteals", "steals"], 0.7, 1, { cbb: 7, nba: 8 }, { cbb: 2.2, nba: 1.8 }],
  [["avgBlocks", "blocks"], 0.6, 1, { cbb: 3.2, nba: 5 }, { cbb: 1.8, nba: 1.8 }],
  [["assistTurnoverRatio"], 1.0, 1, { cbb: 1.1, nba: 1.9 }, { cbb: 0.6, nba: 0.5 }],
];

export function playerValueFromTeamStats(statsPayload, sport = "cbb") {
  const cats = statsPayload?.results?.stats?.categories || [];
  const flat = {};
  for (const cat of cats) {
    for (const s of cat.stats || []) {
      if (typeof s.value === "number") {
        let v = s.value;
        if (/pct/i.test(s.name || "") && v > 1.5) v = v / 100;
        flat[s.name] = v;
      }
    }
  }
  let z = 0, wsum = 0;
  for (const [names, w, dir, centers, scales] of TEAM_FACTORS) {
    const key = names.find(n => n in flat);
    if (!key) continue;
    const center = centers[sport] ?? centers.cbb ?? 0;
    const scale = scales[sport] ?? scales.cbb ?? 1;
    z += w * ((flat[key] - center) / scale) * dir;
    wsum += w;
  }
  if (!wsum) return null;
  return +Math.min(Math.max(20 + (z / wsum) * 8.5, 5), 40).toFixed(1);
}
