"""Generate mobile/seed.json — the warm-start state for the iPhone PWA.

Contains, per sport: team Elo ratings, running aggregates (records, scoring,
margins), the last synced date, trimmed accuracy history, and tennis ratings.
The phone app starts from this and increments forward with ESPN fetches.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import date, datetime
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from core import espn, model, store
import refresh as R

ROOT = os.path.dirname(os.path.abspath(__file__))
ET = ZoneInfo("America/New_York")


def build_seed():
    seed = {"generated": datetime.now(ET).isoformat(), "sports": {}, "tennis": {},
            "history": {"records": {}}, "props": {}}

    for sport in ("cbb", "nba", "nfl"):
        games = espn.collect_season_results(sport)
        games = [g for g in games if g.get("home", {}).get("id") and g.get("away", {}).get("id")]
        games.sort(key=lambda g: (g["date_et"], g.get("time_et") or ""))
        params = model.SPORT_PARAMS[sport]
        agg, elos = {}, {}
        done = None
        for g in games:
            if g.get("completed"):
                R._apply_result(agg, g)
                model.elo_update(elos, g, params)
                done = g["date_et"]
        # trim aggregates
        agg_out = {}
        for tid, a in agg.items():
            agg_out[tid] = {k: a[k] for k in
                            ("id", "name", "abbr", "logo", "gp", "w", "l",
                             "h_gp", "h_w", "h_l", "a_gp", "a_w", "a_l",
                             "pf", "pa", "h_pf", "h_pa", "a_pf", "a_pa")}
            agg_out[tid]["margins"] = [[d, m] for d, m in a["margins"]]
        seed["sports"][sport] = {
            "elos": {k: round(v, 2) for k, v in elos.items()},
            "agg": agg_out,
            "done": done,
            "params": params,
        }

    # tennis: rolling window ratings + form + last-30d matches
    matches = espn.collect_season_results("tennis")
    matches = [m for m in matches if m["p1"]["id"] and m["p2"]["id"]]
    matches.sort(key=lambda m: (m["date_et"], m.get("time_et") or ""))
    params = model.SPORT_PARAMS["tennis"]
    ratings = model.build_elo_tennis(matches, params)
    form = model.tennis_recent_form(matches)
    keep = [m for m in matches if m.get("completed")][-400:]
    today = datetime.now(ET).date().isoformat()
    seed["tennis"] = {
        "elos": {k: round(v, 2) for k, v in ratings.items()},
        "form": {k: round(v, 4) for k, v in form.items()},
        "params": params,
        "matches": keep[-300:],
        "done": max((m["date_et"] for m in matches), default=today),
    }

    # trimmed history
    h = store.load_history()
    recs = list(h["records"].items())
    seed["history"] = {"records": dict(recs[-2500:])}
    return seed


if __name__ == "__main__":
    seed = build_seed()
    out = os.path.join(ROOT, "mobile", "seed.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out + ".tmp", "w") as f:
        json.dump(seed, f, default=str)
    os.replace(out + ".tmp", out)
    size = os.path.getsize(out) / 1024
    print(f"seed.json written: {size:.0f} KB")
    for s, v in seed["sports"].items():
        print(f"  {s}: {len(v['elos'])} teams, done {v['done']}")
    print(f"  tennis: {len(seed['tennis']['elos'])} players, {len(seed['tennis']['matches'])} matches kept")
    print(f"  history: {len(seed['history']['records'])} records")
