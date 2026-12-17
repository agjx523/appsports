"""Daily refresh: rebuild all sport boards, props, and accuracy from live data.

Run standalone (cron-able):      python3 refresh.py
Or via the dashboard's Refresh button (server calls run_all).

Everything is cached on disk (cache/) so subsequent runs only fetch new dates.
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from core import espn, kalshi, model, props, store

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
os.makedirs(DATA, exist_ok=True)
ET = ZoneInfo("America/New_York")

SPORT_DESC = {
    "cbb": "Win probabilities for every NCAA Division I men's college basketball game, powered by a margin based Elo model and recent scoring form. We only cover games between two Division I teams.",
    "nba": "Win probabilities for every NBA game, powered by a multi-factor statistical model (Elo, season form, scoring margin and roster production).",
    "nfl": "Win probabilities for every NFL game, powered by a multi-factor statistical model (Elo, season form, recent form and scoring margin).",
    "tennis": "Win probabilities for every ATP, WTA and Challenger match, powered by a multi-factor statistical model (rolling Elo and recent form).",
}


def _log(msg, cb=None):
    print(msg, flush=True)
    if cb:
        cb(msg)


def _apply_result(agg, g):
    """Add one completed game into running team aggregates (mutates agg)."""
    hs, as_ = int(g["home"]["score"] or 0), int(g["away"]["score"] or 0)
    for side, mine, opp in (("home", hs, as_), ("away", as_, hs)):
        t = g[side]
        tid = t["id"]
        a = agg.setdefault(tid, {
            "id": tid, "name": t["name"], "abbr": t["abbr"], "logo": t.get("logo"),
            "gp": 0, "w": 0, "l": 0,
            "h_gp": 0, "h_w": 0, "h_l": 0, "a_gp": 0, "a_w": 0, "a_l": 0,
            "pf": 0.0, "pa": 0.0, "h_pf": 0.0, "h_pa": 0.0, "a_pf": 0.0, "a_pa": 0.0,
            "margins": [],
        })
        won = mine > opp
        a["gp"] += 1
        a["w" if won else "l"] += 1
        a["pf"] += mine
        a["pa"] += opp
        pre = "h" if side == "home" else "a"
        a[pre + "_gp"] += 1
        a[pre + "_w" if won else pre + "_l"] += 1
        a[pre + "_pf"] += mine
        a[pre + "_pa"] += opp
        a["margins"].append((g["date_et"], mine - opp))
        gpn = max(a["gp"], 1)
        a["ppg"] = a["pf"] / gpn
        a["papg"] = a["pa"] / gpn
        a["margin"] = (a["pf"] - a["pa"]) / gpn
        a["h_ppg"] = a["h_pf"] / max(a["h_gp"], 1)
        a["h_papg"] = a["h_pa"] / max(a["h_gp"], 1)
        a["a_ppg"] = a["a_pf"] / max(a["a_gp"], 1)
        a["a_papg"] = a["a_pa"] / max(a["a_gp"], 1)


def player_values_for(sport, team_ids):
    """Composite roster-production ratings (+ top names / injuries) per team."""
    out = {}
    for tid in team_ids:
        stats = espn.team_stats(sport, tid)
        rating = model.player_value_from_team_stats(stats, sport=sport)
        if rating is None:
            continue
        players = []
        injuries = []
        ros = espn.team_roster(sport, tid) or {}
        for a in espn.iter_athletes(ros):
            inj = a.get("injuries") or []
            if inj:
                status = (inj[0].get("status") or inj[0].get("details", {}).get("type") or "")
                injuries.append({"name": a.get("displayName"), "status": status})
        out[tid] = {"rating": rating, "players": players, "injuries": injuries[:4]}
    return out


def build_team_sport(sport, cb=None):
    """Retro-predict the season incrementally, then predict upcoming games."""
    params = model.SPORT_PARAMS[sport]
    all_games = espn.collect_season_results(sport)
    all_games = [g for g in all_games if g.get("home", {}).get("id") and g.get("away", {}).get("id")]
    all_games.sort(key=lambda g: (g["date_et"], g.get("time_et") or ""))
    _log(f"[{sport}] {len(all_games)} games loaded from season", cb)

    # Kalshi odds for the upcoming slate
    odds = kalshi.game_odds(sport)

    # Upcoming window: today (or NFL's week window)
    today = datetime.now(ET).date()
    if sport == "nfl":
        window = {(today + timedelta(days=d)).isoformat() for d in range(-3, 9)}
    else:
        window = {today.isoformat()}

    agg = {}
    elos = {}
    predictions = []
    upcoming_ids = set()
    for g in all_games:
        if g["date_et"] in window:
            upcoming_ids.add(g["id"])
        if g.get("completed"):
            g["type"] = "Regular season"
            pred = model.predict_game(g, agg, elos, params, sport, player_values=None)
            if pred:
                predictions.append(pred)
            _apply_result(agg, g)
            model.elo_update(elos, g, params)
        elif g["date_et"] in window:
            pass  # predicted below with full current state

    # Player values for upcoming teams (better than fallback)
    up_teams = set()
    upcoming = [g for g in all_games if g["id"] in upcoming_ids and not g.get("completed")]
    for g in upcoming:
        up_teams.add(g["home"]["id"])
        up_teams.add(g["away"]["id"])
    pv = player_values_for(sport, up_teams) if up_teams else {}

    # attach market odds to upcoming only (historical markets gone)
    kalshi.match_game_odds(upcoming, odds)

    for g in upcoming:
        g["type"] = "Regular season"
        pred = model.predict_game(g, agg, elos, params, sport, player_values=pv)
        if pred:
            predictions.append(pred)

    # history + accuracy
    store.update_history(sport, predictions)
    acc = store.accuracy_report(sport)

    # group upcoming into days
    days = {}
    for p in predictions:
        if not p["completed"]:
            days.setdefault(p["date_et"], []).append(p)
    day_list = [{"date": d, "games": sorted(v, key=lambda x: x["time_et"])}
                for d, v in sorted(days.items())]

    return {
        "sport": sport,
        "label": espn.SPORTS[sport]["label"],
        "description": SPORT_DESC[sport],
        "updated": datetime.now(ET).isoformat(),
        "accuracy": acc,
        "days": day_list,
        "season_games": len(all_games),
    }


def build_tennis(cb=None):
    params = model.SPORT_PARAMS["tennis"]
    matches = espn.collect_season_results("tennis")
    matches = [m for m in matches if m["p1"]["id"] and m["p2"]["id"]]
    matches.sort(key=lambda m: (m["date_et"], m.get("time_et") or ""))
    _log(f"[tennis] {len(matches)} matches loaded from rolling window", cb)

    ratings = model.build_elo_tennis(matches, params)
    form = model.tennis_recent_form(matches)

    today = datetime.now(ET).date().isoformat()
    predictions = []
    for m in matches:
        pred = model.predict_tennis(m, ratings, form, params)
        if pred:
            predictions.append(pred)
    store.update_history("tennis", predictions)
    acc = store.accuracy_report("tennis")

    today_matches = [p for p in predictions if p["date_et"] == today and not p["completed"]]
    recent = [p for p in predictions if p["completed"]][-25:][::-1]

    return {
        "sport": "tennis",
        "label": "Tennis",
        "description": SPORT_DESC["tennis"],
        "updated": datetime.now(ET).isoformat(),
        "accuracy": acc,
        "today": today_matches,
        "recent": recent,
    }


def build_props_board(sport, cb=None):
    today = datetime.now(ET).date().isoformat()
    # games in the props window: today (+ tomorrow for NFL)
    window = {today}
    if sport == "nfl":
        window = {(datetime.now(ET).date() + timedelta(days=d)).isoformat() for d in range(0, 4)}
    games = []
    for dstr in sorted(window):
        d = date.fromisoformat(dstr)
        games.extend(espn.parse_games(espn.scoreboard(sport, d), sport))
    lines = props.build_props(sport, games)
    combos = {}
    try:
        combos = {
            "open_pair": props.combo_candidates(lines, legs=2, window=(0.96, 1.14), limit=1),
            "open_triple": props.combo_candidates(lines, legs=3, window=(1.44, 1.71), limit=1),
            "half_pair": props.combo_candidates(lines, legs=2, window=(0.70, 0.84), limit=1),
            "half_triple": props.combo_candidates(lines, legs=3, window=(1.05, 1.26), limit=1),
        }
    except Exception as e:
        _log(f"[props {sport}] combo error: {e}", cb)
    return {
        "sport": sport,
        "updated": datetime.now(ET).isoformat(),
        "date": today,
        "games": [{"id": g["id"], "home": g["home"]["name"], "away": g["away"]["name"],
                   "time_et": g["time_et"]} for g in games],
        "lines": lines,
        "combos": combos,
    }


def run_all(force=False, cb=None):
    t0 = time.time()
    meta = {"updated": datetime.now(ET).isoformat(), "sports": {}}
    for sport in ("cbb", "nba", "nfl"):
        try:
            board = build_team_sport(sport, cb)
            _write(f"{sport}.json", board)
            meta["sports"][sport] = {
                "label": board["label"],
                "games_today": sum(len(d["games"]) for d in board["days"]),
                "accuracy": board["accuracy"]["overall"],
            }
            _log(f"[{sport}] board written", cb)
        except Exception as e:
            _log(f"[{sport}] FAILED: {e}", cb)
            import traceback; traceback.print_exc()
    try:
        board = build_tennis(cb)
        _write("tennis.json", board)
        meta["sports"]["tennis"] = {
            "label": "Tennis",
            "games_today": len(board["today"]),
            "accuracy": board["accuracy"]["overall"],
        }
    except Exception as e:
        _log(f"[tennis] FAILED: {e}", cb)
        import traceback; traceback.print_exc()
    for sport in ("nba", "nfl"):
        try:
            pb = build_props_board(sport, cb)
            _write(f"props_{sport}.json", pb)
            meta["sports"][f"props_{sport}"] = {
                "label": f"{sport.upper()} Props",
                "lines": len(pb["lines"]),
            }
        except Exception as e:
            _log(f"[props {sport}] FAILED: {e}", cb)
            import traceback; traceback.print_exc()
    meta["duration_sec"] = round(time.time() - t0, 1)
    _write("meta.json", meta)
    _log(f"refresh complete in {meta['duration_sec']}s", cb)
    return meta


def _write(name, obj):
    path = os.path.join(DATA, name)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, default=str)
    os.replace(tmp, path)


if __name__ == "__main__":
    run_all(force="--force" in sys.argv)
