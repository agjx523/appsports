"""Win-probability model: margin-based Elo + form / point-diff / player-value
sub-models, blended in logit space, mirroring the SetProb structure:

  CBB  -> ELO, SEASON FORM, POINT DIFF, PLAYER VALUE, OFFENSE, DEFENSE
  NBA  -> ELO, SEASON FORM, POINT DIFF, PLAYER VALUE
  NFL  -> ELO, SEASON FORM, RECENT FORM, POINT DIFF
  TENNIS -> ELO (rolling), RECENT FORM, SET FORM

Final probability = sigmoid(sum of weights * logit(sub-probabilities)).
"""
from __future__ import annotations

import math
from datetime import date

SPORT_PARAMS = {
    # k: Elo K-factor, hca: home-court Elo points, hca_margin: home advantage in
    # margin points for the form/point-diff sub-models, margin_scale: margin->prob
    # scale, form_mix: blend of recency form vs season margin, temp: final logit
    # temperature (calibrated against published market-style boards).
    "cbb":    {"k": 30.0, "hca": 75.0,  "hca_margin": 4.5, "margin_scale": 10.5,
               "elo_init": 1500.0, "form_mix": 0.55, "form_scale_mul": 1.0,
               "pd_scale_mul": 0.7, "temp": 1.4},
    "nba":    {"k": 22.0, "hca": 65.0,  "hca_margin": 2.0, "margin_scale": 11.5,
               "elo_init": 1500.0, "form_mix": 0.55, "form_scale_mul": 1.0,
               "pd_scale_mul": 0.7, "temp": 0.9},
    "nfl":    {"k": 20.0, "hca": 52.0,  "hca_margin": 3.0, "margin_scale": 13.5,
               "elo_init": 1500.0, "form_mix": 0.55, "form_scale_mul": 1.0,
               "pd_scale_mul": 0.7, "temp": 1.3},
    "tennis": {"k": 26.0, "hca": 0.0,   "hca_margin": 0.0, "margin_scale": 1.0,
               "elo_init": 1500.0},
}

WEIGHTS = {
    "cbb":    {"elo": .28, "form": .20, "point_diff": .14, "player_value": .14, "offense": .12, "defense": .12},
    "nba":    {"elo": .30, "form": .22, "point_diff": .18, "player_value": .30},
    "nfl":    {"elo": .32, "form": .22, "recent": .24, "point_diff": .22},
    "tennis": {"elo": .55, "form": .45},
}


def logistic(x):
    return 1.0 / (1.0 + math.exp(-x))


def logit(p):
    p = min(max(p, 1e-4), 1 - 1e-4)
    return math.log(p / (1 - p))


def margin_to_prob(margin, scale):
    """Expected margin -> win probability."""
    return logistic(margin / scale)


# ------------------------------------------------------------------- Elo

def build_elo(games, params):
    """Margin-of-victory Elo over completed games (chronological)."""
    k, hca, init = params["k"], params["hca"], params["elo_init"]
    ratings = {}
    done = [g for g in games if g.get("completed") and g.get("sport") != "tennis"]
    done.sort(key=lambda g: (g["date_et"], g.get("time_et") or ""))
    for g in done:
        h = g["home"]["id"]
        a = g["away"]["id"]
        rh = ratings.get(h, init)
        ra = ratings.get(a, init)
        exp_h = 1.0 / (1.0 + 10 ** (-((rh + hca) - ra) / 400.0))
        result = 1.0 if g["winner"] == "home" else 0.0
        margin = max(g.get("margin") or 1, 1)
        # 538-style margin-of-victory multiplier
        elo_diff = (rh + hca) - ra
        mult = math.log(margin + 1.0) * (2.2 / ((abs(elo_diff) * 0.001) + 2.2))
        delta = k * mult * (result - exp_h)
        ratings[h] = rh + delta
        ratings[a] = ra - delta
    return ratings


def build_elo_tennis(matches, params):
    """Rolling Elo over completed tennis matches."""
    k, init = params["k"], params["elo_init"]
    ratings = {}
    done = [m for m in matches if m.get("completed")]
    done.sort(key=lambda m: (m["date_et"], m.get("time_et") or ""))
    for m in done:
        p1, p2 = m["p1"]["id"], m["p2"]["id"]
        if not p1 or not p2:
            continue
        r1 = ratings.get(p1, init)
        r2 = ratings.get(p2, init)
        exp1 = 1.0 / (1.0 + 10 ** (-(r1 - r2) / 400.0))
        res1 = 1.0 if m.get("winner") == "p1" else 0.0
        # straight-set wins move the rating a little more
        mult = 1.25 if (m.get("winner") == "p1" and "0" not in (m["p1"].get("score") or "").split("-")[-1:]) or \
                       (m.get("winner") == "p2" and "0" not in (m["p2"].get("score") or "").split("-")[-1:]) else 1.0
        try:
            sets = (m["p1"].get("score") or "").split("-")
            if m.get("winner") == "p1" and sets and all(s != "0" for s in sets[1:]):
                mult = 1.25
            elif m.get("winner") == "p2" and sets and all(s != "0" for s in sets[:1]):
                mult = 1.1
        except Exception:
            pass
        delta = k * mult * (res1 - exp1)
        ratings[p1] = r1 + delta
        ratings[p2] = r2 - delta
    return ratings


# --------------------------------------------------- form / point-diff helpers

def recency_margins(margins, halflife=5.0):
    """Exponentially-decayed average margin (recent games weigh more).

    margins: list of signed margins in chronological order.
    """
    if not margins:
        return 0.0
    n = len(margins)
    wsum = vsum = 0.0
    for i, m in enumerate(margins):
        age = n - 1 - i
        w = 0.5 ** (age / halflife)
        wsum += w
        vsum += w * m
    return vsum / max(wsum, 1e-9)


def team_form(agg, halflife=5.0):
    return recency_margins([m for _, m in agg.get("margins", [])], halflife)


def team_recent(agg, n=5):
    ms = [m for _, m in agg.get("margins", [])][-n:]
    return sum(ms) / len(ms) if ms else 0.0


def elo_update(ratings, game, params):
    """Apply one completed game to an Elo dict (in place)."""
    k, hca, init = params["k"], params["hca"], params["elo_init"]
    h, a = game["home"]["id"], game["away"]["id"]
    rh = ratings.get(h, init)
    ra = ratings.get(a, init)
    exp_h = 1.0 / (1.0 + 10 ** (-((rh + hca) - ra) / 400.0))
    result = 1.0 if game["winner"] == "home" else 0.0
    margin = max(game.get("margin") or 1, 1)
    elo_diff = (rh + hca) - ra
    mult = math.log(margin + 1.0) * (2.2 / ((abs(elo_diff) * 0.001) + 2.2))
    delta = k * mult * (result - exp_h)
    ratings[h] = rh + delta
    ratings[a] = ra - delta


# ------------------------------------------------------------------- blend

def blend(parts, weights):
    """Combine sub-probabilities in logit space using named weights."""
    acc = 0.0
    wsum = 0.0
    for name, p in parts.items():
        w = weights.get(name)
        if w and p is not None:
            acc += w * logit(p)
            wsum += w
    if wsum == 0:
        return 0.5
    return logistic(acc / wsum)


def confidence(p_fav):
    if p_fav >= 0.75:
        return "Strong signal"
    if p_fav >= 0.65:
        return "Moderate"
    return "Low confidence"


def edge_label(model_fav, market_fav, same_side):
    """Edge = model% minus market% on the favorite side (matches SetProb display)."""
    if market_fav is None:
        return None, None, None
    edge = round((model_fav - market_fav) * 100)
    agrees = same_side
    return edge, agrees, "Market agrees" if agrees else "Market disagrees"


# ------------------------------------------------------------- game prediction

def predict_game(game, aggs, elos, params, sport, player_values=None):
    """Build the full prediction record for one game (home/away sides)."""
    h, a = game["home"], game["away"]
    ha, aa = aggs.get(h["id"]), aggs.get(a["id"])
    scale = params["margin_scale"]
    hca_pts = params["hca_margin"]  # home advantage in margin points
    pv = player_values or {}

    def elo_p():
        rh = elos.get(h["id"], params["elo_init"])
        ra = elos.get(a["id"], params["elo_init"])
        p = 1.0 / (1.0 + 10 ** (-((rh + params["hca"]) - ra) / 400.0))
        return p, rh, ra

    parts = {}
    detail = {}

    # ELO
    p_elo, rh, ra = elo_p()
    parts["elo"] = p_elo
    detail["elo"] = {"away": round(1 - p_elo, 4), "home": round(p_elo, 4),
                     "ratings": {"home": round(rh), "away": round(ra)}}

    if sport == "tennis":
        # tennis handled by predict_tennis
        return None

    # SEASON FORM (recency-weighted margins, regressed toward season margin)
    fh = team_form(ha) if ha else 0.0
    fa = team_form(aa) if aa else 0.0
    hm0 = (ha["margin"] if ha else 0.0)
    am0 = (aa["margin"] if aa else 0.0)
    mix = params.get("form_mix", 0.62)
    m_form = mix * (fh - fa) + (1 - mix) * (hm0 - am0) + hca_pts
    p_form = margin_to_prob(m_form, scale * params.get("form_scale_mul", 1.25))
    parts["form"] = p_form
    detail["form"] = {"away": round(1 - p_form, 4), "home": round(p_form, 4),
                      "margin": round(m_form, 1)}

    # POINT DIFF (season scoring margin comparison)
    hm = (ha["margin"] if ha else 0.0)
    am = (aa["margin"] if aa else 0.0)
    m_pd = hm - am + hca_pts
    p_pd = margin_to_prob(m_pd, scale * params.get("pd_scale_mul", 0.85))
    parts["point_diff"] = p_pd
    detail["point_diff"] = {
        "away": round(1 - p_pd, 4), "home": round(p_pd, 4),
        "text": {"home": _margin_words(hm), "away": _margin_words(am)},
    }

    # RECENT FORM (NFL only)
    if sport == "nfl":
        rh5 = team_recent(ha) if ha else 0.0
        ra5 = team_recent(aa) if aa else 0.0
        m_rec = rh5 - ra5 + hca_pts
        p_rec = margin_to_prob(m_rec, scale * params.get("rec_scale_mul", 0.9))
        parts["recent"] = p_rec
        detail["recent"] = {"away": round(1 - p_rec, 4), "home": round(p_rec, 4),
                            "last5": {"home": round(rh5, 1), "away": round(ra5, 1)}}

    # PLAYER VALUE (roster production composite, 0-40 rating)
    if sport in ("cbb", "nba"):
        pr_h = pv.get(h["id"], {}).get("rating")
        pr_a = pv.get(a["id"], {}).get("rating")
        if pr_h is None and ha:
            pr_h = _fallback_rating(ha)
        if pr_a is None and aa:
            pr_a = _fallback_rating(aa)
        pr_h = pr_h if pr_h is not None else 20.0
        pr_a = pr_a if pr_a is not None else 20.0
        p_pv = logistic((pr_h - pr_a) / 6.5)
        parts["player_value"] = p_pv
        detail["player_value"] = {
            "away": round(1 - p_pv, 4), "home": round(p_pv, 4),
            "ratings": {"home": round(pr_h), "away": round(pr_a)},
            "players": {"home": pv.get(h["id"], {}).get("players", []),
                        "away": pv.get(a["id"], {}).get("players", [])},
            "injuries": {"home": pv.get(h["id"], {}).get("injuries", []),
                         "away": pv.get(a["id"], {}).get("injuries", [])},
        }

    # OFFENSE / DEFENSE (CBB)
    if sport == "cbb":
        hpf, hapg = (ha["ppg"] if ha else 0), (aa["ppg"] if aa else 0)
        hpa, apa = (ha["papg"] if ha else 0), (aa["papg"] if aa else 0)
        m_off = ((hpf - apa) - (hapg - hpa)) / 2
        p_off = margin_to_prob(m_off, scale * params.get("od_scale_mul", 0.8))
        parts["offense"] = p_off
        detail["offense"] = {"away": round(1 - p_off, 4), "home": round(p_off, 4),
                             "text": {"home": f"{hpf:.0f} scored", "away": f"{hapg:.0f} scored"}}
        m_def = ((apa - hpa) + (hapg - hpf)) / 2  # lower PA better
        p_def = margin_to_prob(m_def, scale * params.get("od_scale_mul", 0.8))
        parts["defense"] = p_def
        detail["defense"] = {"away": round(1 - p_def, 4), "home": round(p_def, 4),
                             "text": {"home": f"{hpa:.0f} allowed", "away": f"{apa:.0f} allowed"}}

    p_home = blend(parts, WEIGHTS[sport])
    p_home = logistic(logit(p_home) * params.get("temp", 1.0))
    p_home = min(max(p_home, 0.01), 0.99)

    # market comparison
    k = game.get("kalshi")
    market_home = k["home"] if k else None
    fav_side = "home" if p_home >= 0.5 else "away"
    fav_prob = p_home if fav_side == "home" else 1 - p_home
    same_side = None
    market_fav = None
    if market_home is not None:
        mk_side = "home" if market_home >= 0.5 else "away"
        market_fav = market_home if mk_side == "home" else 1 - market_home
        same_side = (mk_side == fav_side)
    edge, agrees, market_note = edge_label(fav_prob, market_fav, same_side)

    rec = {
        "id": game["id"],
        "date_et": game["date_et"],
        "time_et": game["time_et"],
        "type": game.get("type", "Regular season"),
        "completed": game.get("completed", False),
        "home": h,
        "away": a,
        "score": {"home": game["home"].get("score"), "away": game["away"].get("score")} if game.get("completed") else None,
        "winner_actual": game.get("winner"),
        "prob_home": round(p_home, 4),
        "prob_away": round(1 - p_home, 4),
        "fav": fav_side,
        "fav_prob": round(fav_prob, 4),
        "confidence": confidence(fav_prob),
        "detail": detail,
        "kalshi": k,
        "market_fav_prob": round(market_fav, 4) if market_fav is not None else None,
        "edge": edge,
        "market_note": market_note,
    }
    return rec


def _margin_words(m):
    m = round(m)
    if abs(m) < 1:
        return "Even"
    if m > 0:
        return f"Wins by {abs(m)} a game"
    return f"Loses by {abs(m)} a game"


def _fallback_rating(agg):
    """0-40 roster-production proxy from scoring margin + win rate."""
    if not agg:
        return 20.0
    wr = agg["w"] / max(agg["gp"], 1)
    r = 20 + wr * 12 + agg["margin"] * 0.45
    return min(max(r, 5), 40)


# ------------------------------------------------------------ tennis prediction

def predict_tennis(match, ratings, recent_map, params):
    p1, p2 = match["p1"], match["p2"]
    r1 = ratings.get(p1["id"], params["elo_init"])
    r2 = ratings.get(p2["id"], params["elo_init"])
    p_elo = 1.0 / (1.0 + 10 ** (-(r1 - r2) / 400.0))

    f1 = recent_map.get(p1["id"], 0.5)
    f2 = recent_map.get(p2["id"], 0.5)
    p_form = logistic((f1 - f2) * 3.2)

    p1_prob = blend({"elo": p_elo, "form": p_form}, WEIGHTS["tennis"])
    p1_prob = min(max(p1_prob, 0.02), 0.98)
    fav = "p1" if p1_prob >= 0.5 else "p2"
    fav_prob = p1_prob if fav == "p1" else 1 - p1_prob
    return {
        "id": match["id"],
        "date_et": match["date_et"],
        "time_et": match["time_et"],
        "tournament": match["tournament"],
        "draw": match["draw"],
        "tour": match["tour"],
        "completed": match["completed"],
        "status": match.get("status"),
        "note": match.get("note"),
        "p1": p1,
        "p2": p2,
        "winner_actual": match.get("winner"),
        "prob_p1": round(p1_prob, 4),
        "prob_p2": round(1 - p1_prob, 4),
        "fav": fav,
        "fav_prob": round(fav_prob, 4),
        "confidence": confidence(fav_prob),
        "detail": {
            "elo": {"p1": round(p_elo, 4), "p2": round(1 - p_elo, 4),
                    "ratings": {"p1": round(r1), "p2": round(r2)}},
            "form": {"p1": round(p_form, 4), "p2": round(1 - p_form, 4),
                     "recent": {"p1": round(f1, 3), "p2": round(f2, 3)}},
        },
        "kalshi": None,
        "market_fav_prob": None,
        "edge": None,
        "market_note": None,
    }


def tennis_recent_form(matches, halflife_days=30.0):
    """Per-player recent win rate weighted by recency (from rolling window)."""
    from datetime import date as _date
    wins, games = {}, {}
    today = _date.today()
    for m in matches:
        if not m.get("completed") or not m.get("winner"):
            continue
        try:
            d = _date.fromisoformat(m["date_et"])
        except Exception:
            continue
        age = (today - d).days
        w = 0.5 ** (age / halflife_days)
        for side in ("p1", "p2"):
            pid = m[side]["id"]
            if not pid:
                continue
            games[pid] = games.get(pid, 0.0) + w
            if m["winner"] == side:
                wins[pid] = wins.get(pid, 0.0) + w
    return {pid: wins.get(pid, 0.0) / games[pid] for pid in games if games[pid] > 0.2}


# ------------------------------------------------------------ player value

# factor spec: (candidate stat names, weight, direction, centers per sport, scale)
TEAM_FACTORS = [
    (("avgPoints",), 1.6, 1, {"cbb": 72, "nba": 112}, {"cbb": 12, "nba": 8}),
    (("avgRebounds", "totalRebounds"), 0.9, 1, {"cbb": 35, "nba": 43}, {"cbb": 6, "nba": 5}),
    (("avgAssists", "assists"), 0.9, 1, {"cbb": 13, "nba": 25}, {"cbb": 4, "nba": 4}),
    (("fieldGoalPct",), 1.3, 1, {"cbb": 0.44, "nba": 0.465}, {"cbb": 0.07, "nba": 0.035}),
    (("threePointFieldGoalPct",), 1.0, 1, {"cbb": 0.34, "nba": 0.36}, {"cbb": 0.05, "nba": 0.03}),
    (("freeThrowPct",), 0.6, 1, {"cbb": 0.71, "nba": 0.78}, {"cbb": 0.09, "nba": 0.05}),
    (("avgTurnovers", "turnovers"), 0.9, -1, {"cbb": 13, "nba": 14}, {"cbb": 3, "nba": 2.5}),
    (("avgSteals", "steals"), 0.7, 1, {"cbb": 7, "nba": 8}, {"cbb": 2.2, "nba": 1.8}),
    (("avgBlocks", "blocks"), 0.6, 1, {"cbb": 3.2, "nba": 5}, {"cbb": 1.8, "nba": 1.8}),
    (("assistTurnoverRatio",), 1.0, 1, {"cbb": 1.1, "nba": 1.9}, {"cbb": 0.6, "nba": 0.5}),
]


def player_value_from_team_stats(stats_payload, sport="cbb"):
    """Composite roster-production rating (0-40 scale) from team season stats.

    ESPN percent stats arrive on 0-100 scale for college and 0-1 scale for the
    NBA — normalize anything that looks like percent points.
    """
    if not stats_payload:
        return None
    cats = (((stats_payload.get("results") or {}).get("stats") or {}).get("categories")) or []
    flat = {}
    for cat in cats:
        for s in cat.get("stats", []):
            v = s.get("value")
            if isinstance(v, (int, float)):
                name = s.get("name") or ""
                if ("Pct" in name or "pct" in name) and v > 1.5:
                    v = v / 100.0
                flat[name] = v
    z = wsum = 0.0
    for names, w, direction, centers, scales in TEAM_FACTORS:
        v = next((flat[n] for n in names if n in flat), None)
        if v is None:
            continue
        center = centers.get(sport, centers.get("cbb", 0))
        scale = scales.get(sport, scales.get("cbb", 1))
        z += w * ((v - center) / scale) * direction
        wsum += w
    if wsum == 0:
        return None
    rating = 20 + (z / wsum) * 8.5
    return round(min(max(rating, 5), 40), 1)
