"""ESPN public API client with on-disk caching.

Data sources (all free, no key):
  - site.api.espn.com scoreboards per sport/date (games, results, records)
  - team statistics endpoint (roster-production aggregates for PLAYER VALUE)
  - athlete gamelogs (NBA/NFL player props last-5 form)
  - tennis scoreboard (ATP/WTA incl. challenger events grouped per tournament)
"""
from __future__ import annotations

import json
import os
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, "cache")
os.makedirs(CACHE, exist_ok=True)

ET = ZoneInfo("America/New_York")

SPORTS = {
    "cbb": {
        "label": "College Basketball",
        "path": "basketball/mens-college-basketball",
        "groups": "50",            # Division I board
        "season_start": "2026-11-02",
    },
    "nba": {
        "label": "NBA",
        "path": "basketball/nba",
        "groups": None,
        "season_start": "2026-10-20",
    },
    "nfl": {
        "label": "NFL",
        "path": "football/nfl",
        "groups": None,
        "season_start": "2026-09-09",
    },
    "tennis": {
        "label": "Tennis",
        "path": None,  # handled separately (atp + wta)
        "season_start": None,
    },
}

_sess = requests.Session()
_sess.headers.update({"User-Agent": "Mozilla/5.0 (setprob-clone; personal model)"})
_last_call = 0.0


def _throttle(min_gap=0.12):
    global _last_call
    gap = time.time() - _last_call
    if gap < min_gap:
        time.sleep(min_gap - gap)
    _last_call = time.time()


def get_json(url, params=None, cache_key=None, ttl_hours=6.0, force=False):
    """GET JSON with a simple disk cache. cache_key is a filesystem-safe id."""
    path = os.path.join(CACHE, (cache_key or url.replace("/", "_").replace(":", "")[:180]) + ".json")
    if not force and os.path.exists(path):
        age = time.time() - os.path.getmtime(path)
        if age < ttl_hours * 3600:
            with open(path) as f:
                return json.load(f)
    _throttle()
    try:
        r = _sess.get(url, params=params, timeout=30)
        if r.status_code != 200:
            return None
        data = r.json()
    except Exception:
        return None
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)
    return data


# ---------------------------------------------------------------- scoreboards

def scoreboard(sport: str, day: date, force=False):
    """Return the ESPN scoreboard payload for one sport on one date (ET)."""
    if sport == "tennis":
        return None
    cfg = SPORTS[sport]
    params = {"dates": day.strftime("%Y%m%d")}
    if cfg["groups"]:
        params["groups"] = cfg["groups"]
    url = f"https://site.api.espn.com/apis/site/v2/sports/{cfg['path']}/scoreboard"
    return get_json(url, params=params,
                    cache_key=f"sb_{sport}_{day.isoformat()}", ttl_hours=20, force=force)


def tennis_scoreboard(tour: str, day: date, force=False):
    """tour: 'atp' | 'wta'."""
    url = f"https://site.api.espn.com/apis/site/v2/sports/tennis/{tour}/scoreboard"
    return get_json(url, params={"dates": day.strftime("%Y%m%d")},
                    cache_key=f"sb_tennis_{tour}_{day.isoformat()}", ttl_hours=20, force=force)


def season_calendar(sport: str):
    """List of game dates (ET date objects) for the current season."""
    cfg = SPORTS[sport]
    url = f"https://site.api.espn.com/apis/site/v2/sports/{cfg['path']}/scoreboard"
    data = get_json(url, cache_key=f"calendar_{sport}", ttl_hours=24)
    out = []
    if data:
        for lg in data.get("leagues", []):
            for c in lg.get("calendar", []):
                try:
                    d = datetime.fromisoformat(c.replace("Z", "+00:00")).astimezone(ET).date()
                    out.append(d)
                except Exception:
                    pass
    if not out:  # fall back to a naive range
        start = date.fromisoformat(cfg["season_start"])
        out = [start + timedelta(days=i) for i in range((date.today() - start).days + 1)]
    return sorted(set(out))


# ---------------------------------------------------------------- team stats

def team_stats(sport: str, team_id: str, force=False):
    cfg = SPORTS[sport]
    url = f"https://site.api.espn.com/apis/site/v2/sports/{cfg['path']}/teams/{team_id}/statistics"
    return get_json(url, cache_key=f"tstats_{sport}_{team_id}", ttl_hours=12, force=force)


def team_roster(sport: str, team_id: str, force=False):
    cfg = SPORTS[sport]
    url = f"https://site.api.espn.com/apis/site/v2/sports/{cfg['path']}/teams/{team_id}/roster"
    return get_json(url, cache_key=f"roster_{sport}_{team_id}", ttl_hours=24, force=force)


def iter_athletes(roster_payload):
    """Yield athlete dicts from either roster shape (flat list or position groups)."""
    for a in (roster_payload or {}).get("athletes", []) or []:
        if isinstance(a, dict) and "items" in a:
            for it in a.get("items", []):
                if isinstance(it, dict):
                    yield it
        elif isinstance(a, dict):
            yield a


def athlete_gamelog(sport: str, athlete_id: str, force=False):
    path = {"nba": "basketball/nba", "nfl": "football/nfl"}[sport]
    url = f"https://site.web.api.espn.com/apis/common/v3/sports/{path}/athletes/{athlete_id}/gamelog"
    return get_json(url, cache_key=f"gamelog_{sport}_{athlete_id}", ttl_hours=8, force=force)


# ---------------------------------------------------------------- extraction

def parse_games(payload, sport):
    """Extract normalized game dicts from a scoreboard payload."""
    games = []
    if not payload:
        return games
    for ev in payload.get("events", []):
        comp = (ev.get("competitions") or [{}])[0]
        season = ev.get("season") or {}
        stype = season.get("type")
        if isinstance(stype, dict):
            stype = stype.get("id")
        if str(stype) == "1" or season.get("slug") == "preseason":
            continue  # regular season (and postseason) only
        status = ev.get("status", {}).get("type", {})
        state = status.get("state")  # pre / in / post
        comps = comp.get("competitors", [])
        if len(comps) != 2:
            continue
        away = next((c for c in comps if c.get("homeAway") == "away"), comps[0])
        home = next((c for c in comps if c.get("homeAway") == "home"), comps[1])
        dt_utc = datetime.fromisoformat(ev["date"].replace("Z", "+00:00"))
        game = {
            "id": ev.get("id"),
            "sport": sport,
            "date_et": dt_utc.astimezone(ET).strftime("%Y-%m-%d"),
            "time_et": dt_utc.astimezone(ET).strftime("%I:%M %p").lstrip("0"),
            "name": ev.get("name"),
            "short_name": ev.get("shortName"),
            "state": state,
            "status": status.get("shortDetail") or status.get("description"),
            "type": "Regular season",
            "neutral": bool(comp.get("neutralSite")),
            "conference": bool(comp.get("conferenceCompetition")),
            "completed": state == "post" or bool(status.get("completed")),
            "home": _side(home),
            "away": _side(away),
        }
        if game["completed"]:
            hs, as_ = int(game["home"]["score"] or 0), int(game["away"]["score"] or 0)
            game["winner"] = "home" if hs > as_ else "away"
            game["margin"] = abs(hs - as_)
        games.append(game)
    return games


def _side(c):
    t = c.get("team", {})
    recs = {r.get("type"): r.get("summary") for r in c.get("records", [])}
    return {
        "id": t.get("id"),
        "name": t.get("displayName"),
        "short": t.get("shortDisplayName") or t.get("name"),
        "abbr": t.get("abbreviation"),
        "logo": (t.get("logos") or [{}])[0].get("href"),
        "score": c.get("score"),
        "home_away": c.get("homeAway"),
        "record": recs.get("total"),
        "record_home": recs.get("home"),
        "record_road": recs.get("road"),
        "winner": c.get("winner"),
    }


# ---------------------------------------------------------------- tennis

def parse_tennis(payload, tour):
    """Extract matches from a tennis scoreboard (event -> groupings -> competitions)."""
    out = []
    if not payload:
        return out
    for ev in payload.get("events", []):
        tourney = ev.get("name", "")
        for g in ev.get("groupings", []):
            draw = (g.get("grouping") or {}).get("displayName", "")
            for comp in g.get("competitions", []):
                st = comp.get("status", {}).get("type", {})
                comps = comp.get("competitors", [])
                if len(comps) != 2:
                    continue
                c0, c1 = comps[0], comps[1]
                a0 = c0.get("athlete", {})
                a1 = c1.get("athlete", {})
                dt_utc = datetime.fromisoformat(comp["date"].replace("Z", "+00:00"))
                note = ""
                for n in comp.get("notes", []):
                    if n.get("type") == "event":
                        note = n.get("text", "")
                match = {
                    "id": comp.get("id"),
                    "sport": "tennis",
                    "tour": tour.upper(),
                    "tournament": tourney,
                    "draw": draw,
                    "date_et": dt_utc.astimezone(ET).strftime("%Y-%m-%d"),
                    "time_et": dt_utc.astimezone(ET).strftime("%I:%M %p").lstrip("0"),
                    "completed": st.get("state") == "post" or bool(st.get("completed")),
                    "status": st.get("shortDetail") or st.get("description"),
                    "note": note,
                    "p1": {"id": a0.get("id") or c0.get("id"), "name": a0.get("displayName") or "TBD",
                           "country": (a0.get("flag") or {}).get("alt", ""),
                           "winner": c0.get("winner"), "score": _set_score(c0)},
                    "p2": {"id": a1.get("id") or c1.get("id"), "name": a1.get("displayName") or "TBD",
                           "country": (a1.get("flag") or {}).get("alt", ""),
                           "winner": c1.get("winner"), "score": _set_score(c1)},
                }
                if match["completed"]:
                    match["winner"] = "p1" if c0.get("winner") else "p2"
                out.append(match)
    return out


def _set_score(c):
    vals = [int(ls.get("value", 0)) for ls in c.get("linescores", [])]
    return "-".join(str(v) for v in vals)


def collect_season_results(sport, force=False):
    """Walk the season calendar and return all completed games + team aggregates."""
    all_games = []
    if sport == "tennis":
        today = date.today()
        for i in range(60, -1, -1):
            d = today - timedelta(days=i)
            for tour in ("atp", "wta"):
                all_games.extend(parse_tennis(tennis_scoreboard(tour, d, force=force), tour))
    else:
        for d in season_calendar(sport):
            if d > date.today():
                continue
            all_games.extend(parse_games(scoreboard(sport, d, force=force), sport))
    return all_games


def team_aggregates(games):
    """Compute W-L, home/away splits, points for/against, margins per team."""
    teams = {}
    for g in games:
        if not g.get("completed"):
            continue
        if g["sport"] == "tennis":
            continue
        hs = int(g["home"]["score"] or 0)
        as_ = int(g["away"]["score"] or 0)
        for side, opp_score, my_score in (("home", as_, hs), ("away", hs, as_)):
            t = g[side]
            tid = t["id"]
            agg = teams.setdefault(tid, {
                "id": tid, "name": t["name"], "abbr": t["abbr"], "logo": t.get("logo"),
                "gp": 0, "w": 0, "l": 0,
                "h_gp": 0, "h_w": 0, "h_l": 0,
                "a_gp": 0, "a_w": 0, "a_l": 0,
                "pf": 0.0, "pa": 0.0,
                "h_pf": 0.0, "h_pa": 0.0, "a_pf": 0.0, "a_pa": 0.0,
                "margins": [],  # (date, signed margin from team's view)
            })
            agg["gp"] += 1
            agg["pf"] += my_score
            agg["pa"] += opp_score
            won = my_score > opp_score
            agg["w" if won else "l"] += 1
            pre = "h" if side == "home" else "a"
            agg[pre + "_gp"] += 1
            agg[pre + "_w" if won else pre + "_l"] += 1
            agg[pre + "_pf"] += my_score
            agg[pre + "_pa"] += opp_score
            agg["margins"].append((g["date_et"], my_score - opp_score))
    for agg in teams.values():
        gpn = max(agg["gp"], 1)
        agg["ppg"] = agg["pf"] / gpn
        agg["papg"] = agg["pa"] / gpn
        agg["margin"] = (agg["pf"] - agg["pa"]) / gpn
        agg["h_ppg"] = agg["h_pf"] / max(agg["h_gp"], 1)
        agg["h_papg"] = agg["h_pa"] / max(agg["h_gp"], 1)
        agg["a_ppg"] = agg["a_pf"] / max(agg["a_gp"], 1)
        agg["a_papg"] = agg["a_pa"] / max(agg["a_gp"], 1)
        agg["margins"].sort(key=lambda x: x[0])
    return teams
