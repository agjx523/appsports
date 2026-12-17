# GitHub setup — get the iPhone app online (one time, ~10 minutes)

End result: a URL like `https://YOU.github.io/my-setprob/mobile/` that

* you open in Safari → **Share → Add to Home Screen** (installs as an app), and
* is **re-updated automatically every morning at ~9:05 AM** by the included
  GitHub Actions workflow.

> Use a **Public** repo — GitHub Pages is not available on private repos for
> free accounts. The content is just sports predictions; there's no personal
> data in it.

---

## Step 0 — Download and unzip

Download `setprob-github.zip` (from the chat or the project folder) and unzip it.
You should see a folder containing: `.github`, `.gitignore`, `.nojekyll`,
`README.md`, `core`, `data`, `mobile`, `refresh.py`, `make_seed.py`, …

## Step 1 — GitHub account

Go to [github.com](https://github.com) → **Sign up** (free) if you don't have an
account. Confirm your email.

## Step 2 — Create the repository

1. Click **+** (top right) → **New repository**
2. Repository name: `my-setprob` (any name works)
3. Choose **Public**
4. Click **Create repository**

## Step 3 — Upload the files

1. In the new repo, click **Add file** → **Upload files**
2. Open the unzipped folder.
   * **Mac:** press **Cmd + Shift + .** (dot) first — otherwise Finder hides the
     `.github`, `.gitignore`, `.nojekyll` files and they won't upload.
3. Select **everything inside the folder** (not the folder itself) and drag it
   into the upload box.
   > If you drag the *folder* instead of its contents, everything ends up nested
   > one level too deep and the daily automation can't find the scripts. If the
   > file list shows a `setprob-github` folder at the top, delete and redo.
4. Wait for the upload to finish → **Commit changes**

## Step 4 — Verify two special files

In the repo's file list confirm these exist (create them via **Add file →
Create new file** if the upload skipped them):

* `.nojekyll` — empty file (disables GitHub's markdown site builder)
* `.github/workflows/daily-refresh.yml` — the daily automation. Full text is in
  the copy of this project (`setprob/.github/workflows/daily-refresh.yml`);
  paste it if you need to create it manually.

## Step 5 — Turn on GitHub Pages

1. Repo **Settings** → **Pages** (left sidebar)
2. Source: **Deploy from a branch**
3. Branch: **main**, Folder: **/ (root)** → **Save**
4. After 1–2 minutes the top of the page shows: *Your site is live at
   `https://YOU.github.io/my-setprob/`*
5. Your **app** is at: `https://YOU.github.io/my-setprob/mobile/`

## Step 6 — Let the workflow publish

1. Repo **Settings** → **Actions** → **General**
2. Under *Workflow permissions*: **Read and write permissions** → **Save**

## Step 7 — Run the model once now

1. Open the **Actions** tab → **Daily model refresh** → **Run workflow** →
   **Run workflow**
2. First run takes ~3–5 minutes (it builds the full season). Green ✓ = done,
   and it commits fresh data ("Daily refresh: YYYY-MM-DD").

## Step 8 — Install on your iPhone

1. On your iPhone, open Safari → go to `https://YOU.github.io/my-setprob/mobile/`
2. Tap the **Share** button → **Add to Home Screen** → **Add**
3. Open the app → tap **⟳ Refresh** → today's board appears.

## Daily use through the year

* The workflow refreshes every morning (~9:05 AM Las Vegas; GitHub sometimes
  delays cron runs by up to 30 min).
* Open the app → **⟳ Refresh** pulls the latest published model.
* **Long-press Refresh** = force a live sync straight from ESPN (ignores the
  published data).
* For an intraday update: open the repo's **Actions** tab on any device →
  **Run workflow**.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `404` at the app URL | Pages needs 1–2 min the first time. Check Settings → Pages shows the green "Your site is live". URL must end in `/mobile/`. |
| Workflow run is red ✗ | Open the run log. Most common cause: Step 6 not done (push permission). Also check Actions isn't disabled. |
| Pages build error | Make sure `.nojekyll` was uploaded (Step 4). |
| Repo shows a nested folder at the top | You dragged the folder itself — see Step 3 note. |
| Can't create a private repo's Pages | Expected — Pages on private repos needs GitHub Pro. Keep the repo public. |
| iPhone app shows stale numbers | Tap ⟳ Refresh; if still stale, open the repo → Actions → run the workflow, wait for ✓, refresh again. |
