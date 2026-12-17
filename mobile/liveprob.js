/* SetProb mobile — in-game live win probability + alert criteria.
   Live model: final margin ~ current diff + pregame drift over remaining time,
   with random-walk noise scaling with sqrt(time left):
       P = Phi( (diff + rate*secsLeft) / (margin_scale * sqrt(secsLeft/total)) )
   Consistent with the pregame model at tip-off and with reality at 0:00. */
"use strict";

import { logistic, logit, marginToProb } from "./model.js";

const CFG = {
  nba:  { total: 48 * 60, periods: 4, periodLen: 12 * 60, scale: 11.5, label: "NBA" },
  cbb:  { total: 40 * 60, periods: 2, periodLen: 20 * 60, scale: 10.5, label: "CBB" },
  nfl:  { total: 60 * 60, periods: 4, periodLen: 15 * 60, scale: 13.5, label: "NFL" },
};

export const normCdf = x => {
  // Abramowitz-Stegun approximation
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (1.330274429 * Math.pow(t, 4) - 1.821255978 * Math.pow(t, 3)
    + 1.781477937 * Math.pow(t, 2) - 0.3565378 * t + 0.319381530);
  return x > 0 ? 1 - p : p;
};

/* "5:24" -> 324 seconds. Handles "0:45", "12:31", "HT", empty. */
export function parseClockSeconds(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (/^(HT|Halftime|End of|Qtr|—|-)$/i.test(s)) return 0;
  const m = s.match(/^(\d+):(\d{2})$/);
  if (m) return (+m[1]) * 60 + (+m[2]);
  const n = s.match(/^(\d+)$/);
  if (n) return +n[1] * 60;
  return null;
}

/* Total remaining seconds in regulation (OT handled as a short window). */
export function gameClock(sport, period, clockStr) {
  const cfg = CFG[sport];
  if (!cfg) return { secondsLeft: null, totalSec: null, isLate: false, ot: false };
  const clk = parseClockSeconds(clockStr);
  const p = +period || 1;
  const ot = p > cfg.periods;
  if (ot) {
    return { secondsLeft: Math.max(clk ?? cfg.periodLen, 1), totalSec: cfg.periodLen, isLate: true, ot: true };
  }
  const secondsLeft = (cfg.periods - p) * cfg.periodLen + (clk ?? cfg.periodLen);
  return { secondsLeft: Math.max(secondsLeft, 0), totalSec: cfg.total, isLate: p === cfg.periods, ot: false };
}

/* Live home-win probability. */
export function liveWinProb(sport, homeScore, awayScore, secondsLeft, totalSec, pregameHomeProb) {
  const cfg = CFG[sport];
  const diff = (homeScore || 0) - (awayScore || 0);
  if (secondsLeft == null) return pregameHomeProb;
  if (secondsLeft <= 2) return diff > 0 ? 0.995 : diff < 0 ? 0.005 : 0.5;
  const frac = Math.min(Math.max(secondsLeft / totalSec, 0.004), 1.15);
  const sd = cfg.scale * Math.sqrt(frac);
  // pregame margin expectation -> per-second drift over what's left
  const preMargin = cfg.scale * logit(pregameHomeProb ?? 0.5);
  const rate = preMargin / totalSec;
  const mu = diff + rate * secondsLeft;
  return Math.min(Math.max(normCdf(mu / sd), 0.003), 0.997);
}

/* American odds for display: p=0.94 -> -1567 */
export function americanOdds(p) {
  if (p == null || p <= 0.001) return "—";
  const v = p >= 0.5 ? -(p / (1 - p)) * 100 : ((1 - p) / p) * 100;
  const rounded = p >= 0.5 ? Math.round(v / 10) * 10 : Math.round(v);
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

/* Default alert criteria (user spec): p>=.94, odds<=-1000 (implied by p>=.909),
   clock gate <= 5:00 of the 4th/2nd half / OT. */
export const DEFAULT_PREFS = { prob: 0.94, clockMin: 5, sound: true };

export function evaluate(g, prefs = DEFAULT_PREFS) {
  const favHome = g.liveProb >= 0.5;
  const p = favHome ? g.liveProb : 1 - g.liveProb;
  const favName = favHome ? g.home.name : g.away.name;
  const favScore = favHome ? g.home.score : g.away.score;
  const dogScore = favHome ? g.away.score : g.home.score;
  const odds = americanOdds(p);
  const oddsOk = p >= 0.909;                       // ≈ -1000 or shorter
  const probOk = p >= prefs.prob;
  const clockOk = g.isLate && g.secondsLeft <= prefs.clockMin * 60;
  const qualifies = oddsOk && probOk && clockOk;
  const approaching = !qualifies && p >= 0.80 && (g.isLate || g.secondsLeft <= 12 * 60);
  return {
    favHome, favName, favScore, dogScore, p, odds,
    chips: { oddsOk, probOk, clockOk },
    qualifies, approaching,
    margin: Math.abs((g.home.score || 0) - (g.away.score || 0)),
    clockLabel: clockText(g),
  };
}

export function clockText(g) {
  if (g.secondsLeft == null) return g.detail || "";
  const total = g.secondsLeft;
  const mm = Math.floor(total / 60), ss = total % 60;
  const t = `${mm}:${String(ss).padStart(2, "0")}`;
  if (g.ot) return `${t} · OT`;
  const q = g.sport === "cbb" ? "H2" : `Q${g.period}`;
  return `${t} · ${g.isLate ? q : q}`;
}

/* Tennis: "close to ending" = deciding set, leader >= 5 games and leads by >= 2. */
export function tennisCloseToEnding(m) {
  const sets1 = (m.p1.score || "").split("-").filter(x => x !== "");
  const sets2 = (m.p2.score || "").split("-").filter(x => x !== "");
  const played = Math.max(sets1.length, sets2.length);
  const need = 2; // best of 3 across ATP/WTA/Challenger boards
  if (played < need - 1) return false;
  const g1 = +(sets1[sets1.length - 1] ?? 0), g2 = +(sets2[sets2.length - 1] ?? 0);
  const lead = Math.max(g1, g2);
  const diff = Math.abs(g1 - g2);
  return lead >= 5 && diff >= 2;
}
