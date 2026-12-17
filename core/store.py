"""Prediction history + accuracy tracking.

data/history.json:
  { "records": { "<sport>:<game_id>": {
        "sport","date","matchup","type","fav","fav_team","prob",
        "actual","result","confidence","model_home","kalshi_fav" ... } } }
"""
from __future__ import annotations

import json
import os
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
os.makedirs(DATA, exist_ok=True)
HIST = os.path.join(DATA, "history.json")


def load_history():
    if os.path.exists(HIST):
        with open(HIST) as f:
            return json.load(f)
    return {"records": {}}


def save_history(h):
    tmp = HIST + ".tmp"
    with open(tmp, "w") as f:
        json.dump(h, f)
    os.replace(tmp, HIST)


def update_history(sport, predictions):
    """Merge today's predictions; resolve finished ones. Returns history."""
    h = load_history()
    recs = h["records"]
    for p in predictions:
        key = f"{sport}:{p['id']}"
        if "p1" in p:
            fav_key = "p1" if p["fav"] == "p1" else "p2"
            fav_team = p["p1"]["name"] if fav_key == "p1" else p["p2"]["name"]
        else:
            fav_key = p["fav"]
            fav_team = p["home"]["name"] if p["fav"] == "home" else p["away"]["name"]
        entry = recs.get(key, {
            "sport": sport,
            "date": p["date_et"],
            "matchup": _matchup_label(p),
            "type": p.get("type", "Regular season"),
            "confidence": p["confidence"],
            "fav_team": fav_team,
            "prob": p["fav_prob"],
        })
        entry["prob"] = p["fav_prob"]
        entry["confidence"] = p["confidence"]
        entry["fav_team"] = fav_team
        entry["kalshi_fav"] = p.get("market_fav_prob")
        entry["edge"] = p.get("edge")
        if p.get("completed"):
            actual_key = p.get("winner_actual")
            if actual_key:
                correct = (actual_key == fav_key)
                entry["actual"] = _actual_label(p, actual_key)
                entry["result"] = "correct" if correct else "wrong"
        recs[key] = entry
    save_history(h)
    return h


def _matchup_label(p):
    if "p1" in p:
        return f"{p['p1']['name']} vs {p['p2']['name']}"
    return f"{p['away'].get('abbr') or p['away']['name']} @ {p['home'].get('abbr') or p['home']['name']}"


def _actual_label(p, actual_key):
    if "p1" in p:
        return p["p1"]["name"] if actual_key == "p1" else p["p2"]["name"]
    return p["home"]["name"] if actual_key == "home" else p["away"]["name"]


def accuracy_report(sport):
    h = load_history()
    rows = [r for r in h["records"].values() if r["sport"] == sport]
    decided = [r for r in rows if r.get("result") in ("correct", "wrong")]
    pending = [r for r in rows if not r.get("result")]

    def pct(sub):
        if not sub:
            return None
        c = sum(1 for r in sub if r["result"] == "correct")
        return round(100.0 * c / len(sub), 1)

    strong = [r for r in decided if r.get("confidence") == "Strong signal"]
    moderate = [r for r in decided if r.get("confidence") == "Moderate"]
    low = [r for r in decided if r.get("confidence") == "Low confidence"]

    by_month = {}
    for r in decided:
        m = r["date"][:7]
        by_month.setdefault(m, []).append(r)

    # last 7 / 30 days from decided rows
    all_rows = sorted(rows, key=lambda r: r["date"], reverse=True)
    today = date.today().isoformat()
    def within(days):
        from datetime import timedelta
        cut = (date.today() - timedelta(days=days)).isoformat()
        return [r for r in decided if r["date"] >= cut]

    return {
        "sport": sport,
        "overall": pct(decided),
        "overall_n": len(decided),
        "last7": pct(within(7)),
        "last7_n": len(within(7)),
        "last30": pct(within(30)),
        "last30_n": len(within(30)),
        "by_tier": [
            {"tier": "Strong (75%+)", "games": len(strong), "accuracy": pct(strong)},
            {"tier": "Moderate (65 to 74%)", "games": len(moderate), "accuracy": pct(moderate)},
            {"tier": "Low Confidence (under 65%)", "games": len(low), "accuracy": pct(low)},
        ],
        "by_month": [
            {"month": m, "games": len(v), "accuracy": pct(v)}
            for m, v in sorted(by_month.items(), reverse=True)
        ],
        "all_games": sorted(rows, key=lambda r: r["date"], reverse=True)[:400],
    }
