# SetProb Model — Daily Win Probabilities (all sports)

An independent rebuild of the [SetProb](https://setprob.com) model **structure** — win
probabilities for **Tennis, NFL, NBA and College Basketball** plus **NBA/NFL Player
Props** — with Kalshi market comparison and an accuracy tracker that updates daily.

> Not affiliated with SetProb or Kalshi. Probabilities come from our own margin-based
> Elo + form model computed over public ESPN results; market prices are read from
> Kalshi's public API.

## What's in the box

| Piece | What it does |
|---|---|
| `refresh.py` | **Daily update script.** Rebuilds every board: fetches results, recomputes Elo + form, prices today's games against Kalshi, refreshes prop lines, scores the accuracy tracker. |
| `server.py` | Web dashboard (`python3 server.py` → http://localhost:8000) with a ⟳ Refresh button that runs `refresh.py` live. |
| `static/` | The dashboard UI — SetProb-style game cards, factor breakdowns, edge chips, My Picks slip, props builder, accuracy pages. |
| `core/` | `espn.py` (data), `kalshi.py` (market odds + matching), `model.py` (the model), `props.py` (props pipeline), `store.py` (accuracy history). |
| `data/` | Generated JSON the dashboard reads (`cbb.json`, `nba.json`, `nfl.json`, `tennis.json`, `props_*.json`, `history.json`). |
| `cache/` | Raw API responses, cached per date so daily runs are fast. |

## The model (mirrors SetProb's structure)

Each game is priced by six sub-models, blended in logit space:

| Sub-model | CBB | NBA | NFL | Tennis |
|---|---|---|---|---|
| **ELO** — margin-of-victory Elo (K scaled by margin, home court) | ✓ | ✓ | ✓ | ✓ rolling |
| **SEASON FORM** — recency-weighted scoring margin (halflife 5 games) | ✓ | ✓ | ✓ | |
| **RECENT FORM** — last-5 margins | | | ✓ | ✓ 30-day win rate |
| **POINT DIFF** — season scoring-margin comparison | ✓ | ✓ | ✓ | |
| **PLAYER VALUE** — roster-production composite rating (0–40) | ✓ | ✓ | | |
| **OFFENSE / DEFENSE** — points scored / allowed comparison | ✓ | | | |

* Final probability = sigmoid(Σ w·logit(sub-prob)).
* Confidence tiers: **Strong signal** (≥75%), **Moderate** (65–74%), **Low confidence** (<65%).
* **Edge** = model % − Kalshi % on the favorite side; "Market agrees/disagrees" flags
  whether the model and the market pick the same side.
* Only D-I vs D-I college games are listed.

## Keep it updated daily

### Option A — cron (recommended)
```bash
crontab -e
# refresh every day at 9:05 AM local:
5 9 * * * cd /path/to/setprob && python3 refresh.py >> refresh.log 2>&1
```

### Option B — one click
Run `python3 server.py`, open the dashboard, press **⟳ Refresh**. The first build
takes a few minutes (it backfills the whole season); later runs only fetch new dates
and finish in well under a minute.

### Option C — host it
Any box that can run Python works (a $5 VPS, a Raspberry Pi, Render/Railway free
tier). Run `python3 refresh.py` on a schedule and `python3 server.py` as the web
process. Set `PORT` env var to change the port.

## First run

```bash
cd setprob
python3 refresh.py    # builds data/ — first run backfills the season (~2-5 min)
python3 server.py     # dashboard on http://localhost:8000
```

Requires Python 3.10+ and `requests` (`pip install requests`). No API keys needed.

## iPhone app (personal, no App Store)

The `mobile/` folder is an installable **Progressive Web App** — it runs full-screen
on your iPhone with its own Home Screen icon, stores the model state on the phone,
and updates Elo + probabilities with the ⟳ Refresh button. No App Store, no $99
developer account, no Mac required.

It also has a **🔔 Alerts tab** — a live close-out monitor that polls live games
every 30 seconds and fires sound + notifications when a game hits the lock
criteria (default: ≥94% live win probability, model odds worse than −1000,
≤5:00 left in the 4th / 2nd half / deciding set — adjustable in the tab). It
computes in-game win probability from the live score + pregame model drift, and
lists locks, approaching games, all live games and today's on-deck favorites.

### Install on your iPhone (2 steps)

**1. Host the `mobile/` folder somewhere with an HTTPS URL.** Two options:

* **GitHub Pages (recommended — data also auto-updates daily).**
  Create a free GitHub account + a **public** repo, upload the contents of
  `setprob/` to the repo root (or `git push` the folder), then:
  * Settings → Pages → Source: *Deploy from a branch* → `main` / folder **`/` (root)**
  * Settings → Actions → General → Workflow permissions: *Read and write*
  Your app URL will be `https://YOU.github.io/REPO/mobile/`.
  The included workflow (`.github/workflows/daily-refresh.yml`) then re-runs the
  model **every morning at 9:05 AM Las Vegas time** and republishes the boards —
  your phone just fetches the fresh JSON (including Kalshi edge). You can also
  press *Run workflow* on the Actions tab any time for an intraday refresh.
* **Netlify Drop (2-minute quick start).** Drag the `mobile/` folder onto
  [app.netlify.com/drop](https://app.netlify.com/drop) (free account to keep the
  URL). The app then runs in **Live mode**: it syncs ESPN results directly on your
  phone and computes Elo/probabilities locally (the Kalshi market column stays
  hidden in this mode).

**2. On your iPhone:** open the URL in **Safari** → tap the **Share** button →
**Add to Home Screen**. Done — it opens like a native app.

### Daily use through the year

* Open the app → tap **⟳ Refresh** → it pulls any new results since your last
  sync, updates Elo ratings and re-prices the day's slate. After the first sync,
  refreshes are fast (it only fetches what's new; the model state lives on your
  phone).
* **Long-press Refresh** to force a live re-sync (skips published data).
* The **Stats** tab tracks accuracy automatically (auto-graded every game).
* The app works offline for browsing; it resyncs whenever you're online.
* First launch after a long break backfills missed dates automatically
  (with a progress indicator).

### What runs where

| Piece | Where it runs |
|---|---|
| `mobile/model.js` | The model (Elo + form + blend), JS port — verified numerically identical to the Python engine |
| `mobile/sync.js` | Incremental sync engine: ESPN scoreboards → local state → boards |
| `mobile/seed.json` | Warm-start state (Elo + records as of the last build) so day one is instant |
| `refresh.py` + workflow | Optional cloud daily publisher (GitHub Actions) → hosted mode |

## Notes & limitations

* Historical rows on accuracy pages are reconstructed by replaying the season with the
  same model (pre-game information only), so the tracker is honest from day one.
* PLAYER VALUE is a roster-production composite from team season stats (rebounds,
  assists, efficiency, turnovers...) — SetProb's exact player ratings are proprietary.
* Kalshi team matching is name-similarity based; rare naming collisions fall back to
  "no market shown" rather than a wrong price.
* Props: chances are Kalshi prices; last-5 chips come from ESPN player gamelogs.
  Under-lines use 100% − over price and are marked as less proven, like SetProb does.
* Tennis uses ATP/WTA/Challenger boards from ESPN (rolling 60-day window for form).
