"""Player-props pipeline: Kalshi lines joined with ESPN gamelogs.

Produces ranked lines (highest Kalshi chance first) with:
  last-5 hit chips, last-15 hit counts, minutes context, opponent context,
  plus simple combo candidates (pair / triple inside price windows).
"""
from __future__ import annotations

from . import espn, kalshi

STAT_ALIASES = {
    # normalized stat phrase (from Kalshi title) -> gamelog field
    "points": "pts", "point": "pts", "rebounds": "reb", "rebound": "reb",
    "assists": "ast", "assist": "ast", "steals": "stl", "steal": "stl",
    "blocks": "blk", "block": "blk",
    "combined points, rebounds, and assists": "pra",
    "points rebounds assists": "pra",
    "threes": "tpm", "three pointers": "tpm", "3-pointers made": "tpm",
    "3 pointers made": "tpm",
    "passing yards": "pass_yds", "receiving yards": "rec_yds",
    "rushing yards": "rush_yds", "receptions": "rec",
    "passing attempts": "pass_att", "passing touchdowns": "pass_td",
    "rushing touchdowns": "rush_td", "receiving touchdowns": "rec_td",
}

NBA_GLOG = {"pts": 13, "reb": 7, "ast": 8, "blk": 9, "stl": 10, "min": 0}
# NBA gamelog labels: ['MIN','FG','FG%','3PT','3P%','FT','FT%','REB','AST','BLK','STL','PF','TO','PTS']
NBA_COL = {"min": 0, "reb": 7, "ast": 8, "blk": 9, "stl": 10, "pts": 13}
# 3PT column is "1-2" made-attempt -> parse made
NBA_3PM_COL = 3


def _norm_stat(s):
    s = (s or "").lower().strip().rstrip(".")
    s = " ".join(s.split())
    return STAT_ALIASES.get(s, s)


def _nba_games(gamelog):
    """Return list of dicts: date, opp, min, pts, reb, ast, blk, stl, tpm, pra."""
    if not gamelog:
        return []
    names = gamelog.get("names") or []
    idx = {n: i for i, n in enumerate(names)}
    events = gamelog.get("events") or {}
    cats = []
    for st in gamelog.get("seasonTypes", []):
        cats.extend(st.get("categories", []))
    rows = []
    for cat in cats:
        for e in cat.get("events", []):
            stats = e.get("stats") or []
            if len(stats) < len(names):
                continue

            def fnum(name):
                try:
                    return float(stats[idx[name]])
                except (KeyError, TypeError, ValueError):
                    return 0.0

            tpm = 0.0
            try:
                tpm = float(str(stats[idx["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]]).split("-")[0])
            except Exception:
                pass
            row = {
                "event": e.get("eventId"),
                "min": fnum("minutes"), "pts": fnum("points"), "reb": fnum("totalRebounds"),
                "ast": fnum("assists"), "blk": fnum("blocks"), "stl": fnum("steals"), "tpm": tpm,
            }
            row["pra"] = row["pts"] + row["reb"] + row["ast"]
            rows.append(row)
    # attach game date/opponent via the events map
    out = []
    for r in rows:
        meta = events.get(r["event"], {})
        out.append({**r,
                    "date": (meta.get("gameDate") or "")[:10],
                    "opp": meta.get("opponent", {}).get("abbreviation") or meta.get("opponent", {}).get("displayName", ""),
                    "team": meta.get("team", {}).get("abbreviation", ""),
                    "at_vs": meta.get("atVs", "")})
    out.sort(key=lambda x: x["date"], reverse=True)
    return out


def _nfl_games(gamelog):
    """Merged per-game rows; NFL gamelogs are one flat column list (by name)."""
    if not gamelog:
        return []
    names = gamelog.get("names") or []
    idx = {n: i for i, n in enumerate(names)}
    events = gamelog.get("events") or {}
    rows = {}
    cats = []
    for st in gamelog.get("seasonTypes", []):
        cats.extend(st.get("categories", []))
    for cat in cats:
        for e in cat.get("events", []):
            stats = e.get("stats") or []
            if not stats:
                continue
            eid = e.get("eventId")
            row = rows.setdefault(eid, {"event": eid})

            def fnum(name, dest):
                try:
                    row[dest] = float(stats[idx[name]])
                except (KeyError, TypeError, ValueError):
                    row.setdefault(dest, 0.0)

            if "passingAttempts" in idx:
                fnum("passingAttempts", "pass_att")
                fnum("passingYards", "pass_yds")
                fnum("passingTouchdowns", "pass_td")
            if "rushingAttempts" in idx:
                fnum("rushingAttempts", "rush_att")
                fnum("rushingYards", "rush_yds")
                fnum("rushingTouchdowns", "rush_td")
            if "receptions" in idx:
                fnum("receptions", "rec")
                fnum("receivingYards", "rec_yds")
                fnum("receivingTouchdowns", "rec_td")
    out = []
    for r in rows.values():
        meta = events.get(r["event"], {})
        r["date"] = (meta.get("gameDate") or "")[:10]
        r["opp"] = meta.get("opponent", {}).get("abbreviation") or ""
        r["team"] = meta.get("team", {}).get("abbreviation", "")
        out.append(r)
    out.sort(key=lambda x: x["date"], reverse=True)
    return out


def _f(stats, i):
    try:
        return float(stats[i])
    except (TypeError, ValueError):
        return 0.0


def build_props(sport, games_today, lines=None):
    """Join Kalshi prop lines with player gamelogs; return ranked line records."""
    if lines is None:
        lines = kalshi.prop_lines(sport)

    # roster name -> (athlete id, team id) for teams playing today
    roster_map = {}
    team_by_abbr = {}
    for g in games_today:
        for side in ("home", "away"):
            t = g[side]
            team_by_abbr[t.get("abbr", "").upper()] = t
            if not t.get("id"):
                continue
            ros = espn.team_roster(sport, t["id"]) or {}
            for a in espn.iter_athletes(ros):
                fn = (a.get("fullName") or a.get("displayName") or "").strip()
                if fn:
                    roster_map[kalshi.fold_name(fn)] = {
                        "id": a.get("id"), "name": fn, "team": t,
                        "injuries": a.get("injuries") or [],
                        "position": (a.get("position") or {}).get("abbreviation", ""),
                    }

    # fetch gamelogs only for players with lines
    logs = {}
    needed = set()
    for ln in lines:
        key = kalshi.fold_name(ln["player"])
        if key in roster_map:
            needed.add(roster_map[key]["id"])
    for aid in needed:
        gl = espn.athlete_gamelog(sport, aid)
        if gl:
            logs[aid] = _nba_games(gl) if sport == "nba" else _nfl_games(gl)

    # dedupe same (player, stat, threshold) across a player's upcoming games —
    # keep the soonest occurrence (props in this window belong to one game).
    uniq = {}
    for ln in lines:
        info = roster_map.get(kalshi.fold_name(ln["player"]))
        if not info:
            continue
        if ln.get("threshold") is None:
            continue
        key = (kalshi.fold_name(ln["player"]), ln.get("stat_key"), ln.get("threshold"))
        prev = uniq.get(key)
        if prev is None or (ln.get("occ_date") or "9") < (prev.get("occ_date") or "9"):
            uniq[key] = ln
    lines = list(uniq.values())

    out = []
    for ln in lines:
        info = roster_map.get(kalshi.fold_name(ln["player"]))
        if not info:
            continue
        stat_key = _norm_stat(ln["stat"])
        games = logs.get(info["id"], [])
        vals = [(g.get(stat_key), g) for g in games if g.get(stat_key) is not None]
        last5 = [v for v, _ in vals[:5]]
        last15 = [v for v, _ in vals[:15]]
        th = ln.get("threshold")
        if th is None:
            continue

        def hit(v):
            return v >= th

        h5 = sum(1 for v in last5 if hit(v))
        h15 = sum(1 for v in last15 if hit(v))
        mins = [g.get("min") for _, g in vals[:5] if g.get("min") is not None]
        avg15 = (sum(last15) / len(last15)) if last15 else None
        # minutes trend for combo filtering
        trend = None
        if len(mins) >= 4:
            first = sum(mins[:2]) / 2
            last = sum(mins[-2:]) / 2
            trend = "rising" if last > first + 2 else ("falling" if last < first - 2 else "steady")
        # opponent context: points allowed rank of the opponent (where computable)
        opp_note = ""
        out.append({
            **ln,
            "stat_key": stat_key,
            "player_id": info["id"],
            "player_name": info["name"],
            "position": info.get("position", ""),
            "team": info["team"].get("abbr"),
            "team_name": info["team"].get("name"),
            "opponent": _opponent_of(games_today, info["team"]),
            "games_played": len(last15),
            "hit_last5": h5,
            "hit_last15": h15,
            "last5": [{"v": v, "hit": hit(v)} for v in last5],
            "minutes": mins,
            "min_avg": round(sum(mins) / len(mins), 1) if mins else None,
            "min_trend": trend or "steady",
            "avg15": round(avg15, 1) if avg15 is not None else None,
            "opp_note": opp_note,
            "injuries": info.get("injuries", []),
            "under_chance": round(1 - ln["chance"], 4),
        })
    out.sort(key=lambda r: (-r["chance"], -r["hit_last5"], -r["hit_last15"]))
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out


def _opponent_of(games_today, team):
    for g in games_today:
        if g["home"].get("id") == team.get("id"):
            return {"abbr": g["away"].get("abbr"), "name": g["away"].get("name"), "home": True}
        if g["away"].get("id") == team.get("id"):
            return {"abbr": g["home"].get("abbr"), "name": g["home"].get("name"), "home": False}
    return None


# ---------------------------------------------------------------- combos

def combo_candidates(lines, mode="over", window=(0.96, 1.14), legs=2, limit=1):
    """Best combo(s) inside a total-price window: one line per player and team.

    `window` is the allowed sum of leg prices. Cost to win $10 = (10/legs) × sum
    (buying n=10/legs contracts per leg), matching SetProb's Open Look
    ($4.80–$5.70 → pair sum 0.96–1.14) and Half Court ($3.50–$4.20) windows.
    """
    def price(r):
        if mode == "under":
            return r.get("under_chance", 1 - r["chance"])
        return r.get("yes_ask") or r["chance"]

    avg = ((window[0] + window[1]) / 2) / legs
    pool = [r for r in lines
            if r.get("games_played", 0) >= 5
            and r.get("min_trend") != "falling"
            and abs(price(r) - avg) <= 0.26]
    if mode == "under":
        pool = [r for r in pool if r.get("min_trend") != "rising"]
    pool.sort(key=lambda r: -(r.get("hit_last5", 0) + r.get("hit_last15", 0) * 0.2))
    pool = pool[:60]
    best = []
    from itertools import combinations
    for combo in combinations(range(len(pool)), legs):
        ps = [price(pool[i]) for i in combo]
        s = sum(ps)
        if not (window[0] <= s <= window[1]):
            continue
        players = [pool[i]["player_id"] for i in combo]
        teams = [pool[i]["team"] for i in combo]
        if len(set(players)) != legs or len(set(teams)) != legs:
            continue
        score = sum(pool[i].get("hit_last5", 0) for i in combo) + \
                0.2 * sum(pool[i].get("hit_last15", 0) for i in combo)
        sparse = any(pool[i].get("games_played", 0) < 15 for i in combo)
        best.append({"legs": [pool[i] for i in combo],
                     "cost": round((10.0 / legs) * s, 2),
                     "score": score, "sparse": sparse,
                     "combined_chance": round(_prod([pool[i]["chance"] for i in combo]), 4)})
    best.sort(key=lambda b: (-b["score"], b["cost"]))
    return best[:limit]


def _prod(xs):
    p = 1.0
    for x in xs:
        p *= x
    return p
