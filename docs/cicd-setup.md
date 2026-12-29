# CI/CD setup (Venue-style)

Workflow file: `.github/workflows/ci-cd.yml` (kept locally — the Muse GitHub
App cannot push workflow files, 403 "Resource not accessible by integration").
Karuna adds it once via GitHub web UI or his own git clone.

## Pipeline
- `backend`: Node 22, `npm ci`, typecheck, `npm test` (mock tests, no PG/Redis service needed)
- `frontend`: Node 22, `web/` `npm ci` + production build
- `deploy-backend`: needs both CI jobs; runs on push to `main` / manual dispatch.
  SSH to Oracle: pre-deploy PG backup (keep 7), tag current API image
  `akspira-whatsapp-api:rollback`, `git reset --hard origin/main`,
  `docker compose --profile prod up -d --build postgres redis api worker`,
  health-wait `http://127.0.0.1:4174/health`, logs + fail on timeout.
- Cloudflare Pages UI auto-deploys from the same push via Git integration and
  does NOT wait for CI (same as Akspira Venue).

## One-time manual steps (Karuna)
1. GitHub repo `commandoak111/akspira-whatsapp` → Settings → Secrets and
   variables → Actions → New repository secret, add:
   - `OCI_HOST` = `129.203.25.100`
   - `OCI_USER` = `ubuntu`
   - `OCI_SSH_KEY` = private key whose public key is in the instance
     `~/.ssh/authorized_keys` (use a dedicated deploy keypair, not a personal key)
   - `OCI_APP_DIR` = `/opt/akspira-whatsapp`
2. Add `.github/workflows/ci-cd.yml` to the repo (GitHub web: Add file →
   Create new file → paste; or from own clone `git add/commit/push`).
3. Actions tab → run workflow manually once (workflow_dispatch) → verify
   backend + frontend green, deploy-backend health OK.
4. After Actions deploy verified: disable the Oracle 5-minute auto-deploy cron
   (it bypasses CI): on the instance `crontab -l`, remove the
   `akspira-auto-deploy.sh` line, `crontab -e` save. Until then both paths deploy.
5. Rollback if needed: on instance
   `docker tag akspira-whatsapp-api:rollback <compose api image>` then
   `docker compose --profile prod up -d api worker`, or `git reset --hard <prev-sha>`
   + compose up. DB restore from `backups/pre-deploy-*.sql.gz` if required.
