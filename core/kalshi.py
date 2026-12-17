"""Kalshi public market data: game winner prices + player prop lines.

No API key needed for reading market prices. Tickers discovered live on
2026-12-17: KXNBAGAME, KXNFLGAME, KXNCAAMBGAME, KXNBAPTS/REB/AST/PRA/STL/BLK,
KXNFLPASSYDS/RECYDS/PASSATT (+ more NFL prop series tried opportunistically).
"""
from __future__ import annotations

import re
import time
import unicodedata
from datetime import datetime, timezone

import requests

BASE = "https://api.elections.kalshi.com/trade-api/v2"
_sess = requests.Session()
_sess.headers.update({"User-Agent": "Mozilla/5.0 (setprob-clone; personal model)"})

GAME_SERIES = {
    "nba": ["KXNBAGAME"],
    "nfl": ["KXNFLGAME"],
    "cbb": ["KXNCAAMBGAME"],
}
PROP_SERIES = {
    "nba": {
        "KXNBAPTS": "points", "KXNBAREB": "rebounds", "KXNBAAST": "assists",
        "KXNBAPRA": "pra", "KXNBASTL": "steals", "KXNBABLK": "blocks",
    },
    "nfl": {
        "KXNFLPASSYDS": "pass_yds", "KXNFLRECYDS": "rec_yds",
        "KXNFLPASSATT": "pass_att", "KXNFLRUSHYDS": "rush_yds",
        "KXNFLRECEPTIONS": "receptions", "KXNFLTDS": "tds",
        "KXNFLPASSTD": "pass_td", "KXNFLRUSHTD": "rush_td", "KXNFLRECTD": "rec_td",
    },
}

_last = 0.0


def _get(path, params=None):
    global _last
    gap = time.time() - _last
    if gap < 0.35:
        time.sleep(0.35 - gap)
    _last = time.time()
    for attempt in range(3):
        try:
            r = _sess.get(f"{BASE}{path}", params=params, timeout=25)
            if r.status_code == 429:
                time.sleep(1.5 * (attempt + 1))
                continue
            if r.status_code != 200:
                return {}
            return r.json()
        except Exception:
            time.sleep(0.8)
    return {}


def fetch_series_markets(series_ticker, max_pages=40):
    """All markets of a series (active + recently settled), paginated."""
    markets, cursor = [], None
    for _ in range(max_pages):
        params = {"series_ticker": series_ticker, "limit": 1000}
        if cursor:
            params["cursor"] = cursor
        d = _get("/markets", params)
        ms = d.get("markets", [])
        markets.extend(ms)
        cursor = d.get("cursor")
        if not cursor or not ms:
            break
    return markets


def _price(m):
    """Midpoint of yes bid/ask, falling back to last price. Returns 0..1 or None."""
    def f(x):
        try:
            return float(x)
        except (TypeError, ValueError):
            return None
    bid, ask, last = f(m.get("yes_bid_dollars")), f(m.get("yes_ask_dollars")), f(m.get("last_price_dollars"))
    if bid and ask and bid > 0:
        return max(0.01, min(0.99, (bid + ask) / 2))
    if last and last > 0:
        return max(0.01, min(0.99, last))
    if ask and ask > 0:
        return max(0.01, min(0.99, ask))
    return None


def game_odds(sport):
    """{event_ticker: {"sides": [{"code","name","prob"}], "close_time", "occurrence"}}"""
    out = {}
    for series in GAME_SERIES.get(sport, []):
        for m in fetch_series_markets(series):
            ev = m.get("event_ticker", "")
            if not ev:
                continue
            p = _price(m)
            if p is None:
                continue
            side_name = m.get("no_sub_title") or m.get("title", "").replace(" wins", "").strip()
            code = (m.get("ticker", "").rsplit("-", 1) or [""])[-1].upper()
            entry = out.setdefault(ev, {"sides": [], "close_time": m.get("close_time"),
                                        "occurrence": m.get("occurrence_datetime")})
            entry["sides"].append({"code": code, "name": side_name, "prob": p})
    return out


# ------------------------------------------------------------------ matching

_SFX = {
    "nba": ["trail blazers", "blazers", "76ers", "sixers", "timberwolves", "wolves",
            "mavericks", "mavs", "pelicans", "heat", "magic", "hawks", "celtics",
            "cavaliers", "cavs", "pacers", "bucks", "bulls", "knicks", "nets",
            "raptors", "wizards", "hornets", "pistons", "rockets", "grizzlies",
            "spurs", "thunder", "nuggets", "jazz", "suns", "kings", "clippers",
            "lakers", "warriors", "kings"],
}


def _norm(s):
    s = (s or "").lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"\b(st|saint)\b", "st", s)
    return re.sub(r"\s+", " ", s).strip()


def _sim(k, team):
    """Fraction of Kalshi-key tokens present in the ESPN team name (0..1)."""
    kt = [t for t in k.split() if t not in ("s", "st") or len(k.split()) == 1]
    if not kt:
        return 0.0
    tt = set(team.split())
    hit = sum(1 for t in kt if t in tt)
    return hit / len(kt)


def _abbr_match(code, abbr):
    code, abbr = (code or "").upper(), (abbr or "").upper()
    if not code or not abbr:
        return 0.0
    if code == abbr:
        return 1.0
    if len(code) >= 3 and len(abbr) >= 3 and (code.startswith(abbr) or abbr.startswith(code)):
        return 0.95
    return 0.0


def _ticker_codes(event_ticker):
    """Extract the concatenated team codes from an event ticker: ...-26DEC17SFLAC -> SFLAC."""
    m = re.search(r"\d{2}[A-Z]{3}\d{2}(.+)$", event_ticker or "")
    return m.group(1).upper() if m else ""


def match_game_odds(games, odds):
    """Attach kalshi probs to games.

    Primary: match each market's team code (its ticker suffix, e.g. -PHX) to the
    ESPN abbreviation. Fallback: token-similarity of team names (Kalshi sometimes
    truncates names). Candidate events must occur within a day of the game.
    """
    cands = []
    for gi, g in enumerate(games):
        h_abbr = (g["home"].get("abbr") or "").upper()
        a_abbr = (g["away"].get("abbr") or "").upper()
        hn, an = _norm(g["home"]["name"]), _norm(g["away"]["name"])
        for ev, entry in odds.items():
            occ = (entry.get("occurrence") or "")[:10]
            if occ:
                try:
                    occ_d = datetime.strptime(occ, "%Y-%m-%d").date()
                    game_d = datetime.strptime(g["date_et"], "%Y-%m-%d").date()
                    if abs((occ_d - game_d).days) > 1:
                        continue
                except Exception:
                    pass
            sides = entry.get("sides") or []
            if len(sides) != 2:
                continue
            hp = ap = None
            score = 0.0
            # 1) code matching against ESPN abbreviations
            for s in sides:
                sc_h = _abbr_match(s["code"], h_abbr)
                sc_a = _abbr_match(s["code"], a_abbr)
                if sc_h > sc_a and sc_h > 0:
                    hp = s["prob"]; score += sc_h
                elif sc_a > 0:
                    ap = s["prob"]; score += sc_a
            if hp is not None and ap is not None:
                cands.append((score + 2.0, gi, ev, hp, ap))
                continue
            # 2) name similarity fallback
            hp = ap = None
            score = 0.0
            for s in sides:
                k = _norm(s["name"])
                sc_h, sc_a = _sim(k, hn), _sim(k, an)
                if sc_h >= 0.8 and sc_h >= sc_a:
                    hp = s["prob"]; score += sc_h
                elif sc_a >= 0.8:
                    ap = s["prob"]; score += sc_a
            if hp is not None and ap is not None:
                cands.append((score, gi, ev, hp, ap))
    cands.sort(reverse=True, key=lambda x: x[0])
    used_g, used_e = set(), set()
    for score, gi, ev, hp, ap in cands:
        if gi in used_g or ev in used_e:
            continue
        s = (hp or 0) + (ap or 0)
        if s <= 0:
            continue
        used_g.add(gi)
        used_e.add(ev)
        games[gi]["kalshi"] = {"home": round(hp / s, 4), "away": round(ap / s, 4), "event": ev}
    return games


# ------------------------------------------------------------------ props

_LINE_RE = re.compile(
    r"^(?P<player>.+?):\s*(?:(?P<th>\d+)\+\s*)?(?P<stat>.+?)\s*$", re.I)
_TH_RE = re.compile(r"^(?P<th>\d+)\+\s*(?P<stat>.+)$")


def fold_name(s):
    """Accent-fold + normalize a person's name for matching."""
    s = unicodedata.normalize("NFKD", s or "")
    s = s.encode("ascii", "ignore").decode()
    s = re.sub(r"[.'’\-]", " ", s.lower())
    return re.sub(r"\s+", " ", s).strip()


def prop_lines(sport):
    """Parse Kalshi player-prop markets into normalized lines."""
    lines = []
    stat_map = PROP_SERIES.get(sport, {})
    for series, stat in stat_map.items():
        for m in fetch_series_markets(series):
            title = m.get("title", "")
            mm = _LINE_RE.match(title)
            if not mm:
                continue
            player = mm.group("player").strip()
            stat_name = mm.group("stat").strip()
            th = mm.group("th")
            if th is None:
                tm = _TH_RE.match(stat_name)
                if tm:
                    th = tm.group("th")
                    stat_name = tm.group("stat").strip()
            threshold = int(th) if th is not None else None
            p = _price(m)
            if p is None:
                continue
            try:
                occ = datetime.fromisoformat((m.get("occurrence_datetime") or "").replace("Z", "+00:00"))
                occ_date = occ.strftime("%Y-%m-%d")
            except Exception:
                occ_date = ""
            lines.append({
                "ticker": m.get("ticker"),
                "series": series,
                "stat_key": stat,
                "stat": stat_name,
                "player": player,
                "threshold": threshold,
                "chance": round(p, 4),
                "yes_ask": float(m.get("yes_ask_dollars") or 0),
                "occ_date": occ_date,
                "title": title,
            })
    return lines
