# TugDaddyBets v2.0 — Zero-Cost (`$0/mo`) Launch & Upgrade Guide

TugDaddyBets runs in **dual-mode** out of the box:
- **Static-First (`$0/mo`):** GitHub Actions runs the 8-stage autonomous pipeline and publishes contract-validated JSON snapshots to an orphan `data` branch served via GitHub Pages (CORS-friendly HTTPS). The Next.js static frontend (`web/out`) runs on Netlify Free or Cloudflare Pages and executes 25,000-draw Gaussian Copula simulations in the browser Web Worker (`copula.worker.ts`) with verified Python parity.
- **Live API Mode (One-Flag Upgrade):** Deploy `Dockerfile.backend` to Fly.io or Railway with a persistent volume and flip `NEXT_PUBLIC_DATA_MODE=api`.

---

## 1. Enable GitHub Pages on the Orphan `data` Branch

1. Run `.github/workflows/sports_cycle.yml` once manually (`workflow_dispatch`, `sport=all`, `mode=auto`) to create the orphan `data` branch (contains `.nojekyll` + JSON snapshots only).
2. In your GitHub repo go to **Settings → Pages → Build and deployment**:
   - **Source:** Deploy from a branch
   - **Branch:** `data` / `/ (root)`
3. Note your CORS-friendly HTTPS feed URL:
   ```text
   https://<github-user>.github.io/<repo-name>
   ```
   (GitHub Pages automatically serves `.json` with `Access-Control-Allow-Origin: *` and `.nojekyll` skips Jekyll processing.)

---

## 2. Required GitHub Actions Permissions & Optional Secrets

1. **Repository Settings → Actions → General → Workflow permissions:**
   - Select **Read and write permissions** (`contents: write` is required so `sports_cycle.yml` can force-push snapshots to the orphan `data` branch).
2. **Optional Repository Secrets** (**Settings → Secrets and variables → Actions**):
   - Zero secrets are required to start — `--mode auto` gracefully runs the deterministic 4-league replay adapter when keys are unset.
   - `ODDS_API_KEY` *(optional)*: Enables live sportsbook odds ingestion.
   - `GEMINI_API_KEY` *(optional)*: Enables Gemini editorial narrative generation (falls back automatically to the deterministic narrative compiler when unset).

---

## 3. Deploy Static Frontend (`$0/mo`)

### Why `data` Branch Updates Cost 0 Netlify Build Credits
`sports_cycle.yml` **never** pushes to `main`. It commits exported JSON strictly to an isolated orphan `data` branch with `[skip ci]`. Your frontend host only rebuilds when frontend code on `main` changes — keeping Netlify Free well under its 300 credits/month budget.

### Netlify Free Settings
- **Build command:**
  ```bash
  rm -rf web/.next web/out && NEXT_EXPORT=true NEXT_PUBLIC_DATA_MODE=static pnpm --dir web run build
  ```
- **Publish directory:** `web/out`
- **Production branch:** `main` (`netlify.toml` ignores `data` branch & `[skip ci]` commits)
- **Environment variables:**
  - `NEXT_PUBLIC_DATA_MODE=static`
  - `NEXT_PUBLIC_STATIC_DATA_BASE_URL=https://<github-user>.github.io/<repo-name>`
  - `NEXT_PUBLIC_GITHUB_ACTIONS_URL=https://github.com/<github-user>/<repo-name>/actions/workflows/sports_cycle.yml`

### Cloudflare Pages Settings
- **Framework preset:** None (custom static export)
- **Build command:**
  ```bash
  rm -rf web/.next web/out && NEXT_EXPORT=true NEXT_PUBLIC_DATA_MODE=static pnpm --dir web run build
  ```
- **Build output directory:** `web/out`
- **Environment variables:** Same three `NEXT_PUBLIC_*` vars listed above.
- Route handling is automatically provided by `web/public/_redirects`.

---

## 4. One-Flag Upgrade to Live FastAPI (`Fly.io` / `Railway`)

1. Deploy `Dockerfile.backend` with a persistent disk mounted at `/data`:
   - `DATA_DIR=/data`
   - `ALLOWED_ORIGINS=https://your-frontend.netlify.app,https://your-frontend.pages.dev`
   - `OPS_API_KEY=<generate-strong-random-secret>` (guards `POST /api/v1/ops/trigger` via `X-Ops-Key`)
   - `ODDS_API_KEY` *(optional)* / `GEMINI_API_KEY` *(optional)*
2. *(Optional)* Run the companion scheduler process using `Dockerfile.backend` with command:
   ```bash
   python -m automation.scheduler --mode auto --data-dir /data --no-export
   ```
   Or run all 3 services together locally/on a VPS with `docker compose up --build`.
3. Update two frontend environment variables and redeploy:
   - `NEXT_PUBLIC_DATA_MODE=api`
   - `NEXT_PUBLIC_API_URL=https://your-api.fly.dev`
   (Remove or leave `NEXT_PUBLIC_STATIC_DATA_BASE_URL` unset.)

---

## 5. Local One-Command Dev Bootstrap

```bash
./scripts/dev.sh
```

This initializes `.venv` (if missing), runs one full idempotent replay cycle across NFL, NBA, MLB, and NHL (exporting `web/public/data`), launches FastAPI on `:8000` and Next.js on `:3000`, verifies `/healthz` and `:3000` readiness, and shuts down cleanly on `Ctrl+C`.
