# Hosting for free, and keeping it running

Checked against each provider's own pricing pages on 22 Nov 2026. Free tiers change;
re-check before you sign up.

This app needs four things to stay up: an always-on server for the API, PostgreSQL,
somewhere permanent for uploaded files (agreements, receipts), and HTTPS.

## Options compared

| Option | Cost | Fits this app? | Why |
|---|---|---|---|
| **Oracle Cloud Always Free VM** | $0 | **Best fit** | Arm VM with 2 CPUs / 12 GB RAM and 200 GB disk, "for the life of the account". Runs the whole `deploy/docker-compose.prod.yml` stack as it is: app, database, uploads on disk, HTTPS, backups |
| Google Cloud free e2-micro | $0 | Possible, tight | One small VM in a US region with 30 GB disk. Needs a billing account (card). Little RAM for app plus database |
| Your own PC + Cloudflare Tunnel | $0 (+ a domain) | Works while the PC is on | No open ports or public IP needed. If the PC sleeps, staff and the phone app lose access |
| **Render free + Supabase free** | $0 | **Yes, with the setup in `docs/DEPLOY_RENDER_SUPABASE.md`** | No server to look after. Files and nightly backups go to Supabase Storage (Render's disk is wiped on restart); a 5-minute ping to `/health` keeps Render awake and Supabase active. Limits: 500 MB database, 1 GB files |
| Render free + Neon free | $0 | No | Neon's free compute cannot run 24/7, and Render's own free database is deleted after 30 days |

## Easiest: Render + Supabase

No server to install or update. Follow `docs/DEPLOY_RENDER_SUPABASE.md` (about an hour).
Choose Oracle (below) instead if you expect more than about 1 GB of receipt photos, or
want everything on one machine you control.

## Most room: Oracle Always Free

1. Sign up at cloud.oracle.com. Pick your **home region** carefully (free resources stay in
   it); for India, Mumbai or Hyderabad.
2. Create a VM: shape **VM.Standard.A1.Flex** (Ampere), 2 OCPU, 12 GB, image **Ubuntu**.
   If it says "out of host capacity", try again later or another availability domain.
3. In the VM's network security list, allow inbound TCP **80** and **443**.
4. On the VM, install Docker, copy this project, and follow `docs/DEPLOYMENT.md`. The
   Docker image builds for Arm without changes.
5. Point a domain at the VM's public IP. With no domain, a free dynamic-DNS name (e.g.
   DuckDNS) works with Caddy's automatic HTTPS.

**Watch out for idle reclaim.** Oracle may reclaim an Always Free VM if, over 7 days, its
CPU, network and memory use all stay under 20%. A small rent app is exactly that quiet.
Before relying on it, check Oracle's current terms on whether upgrading the account to
Pay As You Go (still $0 within the free limits, needs a card) exempts it. Either way, keep
off-server backups (below) so a reclaimed VM costs an evening, not your books.

## Phone apps for free

- **Android:** Expo's free plan includes up to 15 Android builds (and 15 iOS builds). Build an
  `.apk` and send staff the link; no Play Store account needed for a private app.
- **iOS:** installing on an iPhone outside Expo Go needs an Apple Developer account
  ($99/year). For a few users at no cost, run the app through **Expo Go** against the hosted
  API.
- Free builds wait in a low-priority queue (Expo mentions 90+ minutes at peak).

## Keeping it running

| How often | What | How |
|---|---|---|
| Daily, automatic | Database and files backed up | The `backup` service in the compose file writes to `deploy/backups/` and keeps 30 days |
| Daily, automatic | Copy backups off the server | `rclone` to Google Drive (15 GB free) or Cloudflare R2 (10 GB free, no download fees) on a cron job |
| Every 15 min, automatic | Google Sheet mirror | A readable copy of the books, see `docs/GOOGLE_SHEETS.md`. Not a backup: it cannot be restored into the app |
| Weekly | Glance at health | Open `https://<your domain>/health`; check Settings → Google Sheets shows a recent update |
| Monthly | Update the system | `sudo apt update && sudo apt upgrade` on the VM, then rebuild the app as in `docs/DEPLOYMENT.md` |
| Every 3 months | Test a restore | Restore last night's dump into a scratch database and open the app against it |
| When staff leave | Revoke access | Settings → Staff → Deactivate. Their sessions end immediately |

Free uptime checks such as UptimeRobot can ping `/health` and email you when it fails;
regular pings also keep the VM from looking idle.

## How much fits in a 500 MB database

Measured on 22 Nov 2026 by loading 100,000 rows into each large table of this app's real
schema (PostgreSQL 17), indexes included:

| Record | Bytes per row |
|---|---|
| Audit log entry for a payment | 1,793 |
| Payment | 506 |
| Rent due (obligation) | 421 |
| Expense | 331 (+ about 980 for its audit entry) |
| Payment allocation | 245 |

One month of rent for one unit (the rent row, 1.2 payments on average because some rent is
paid in parts, their allocations and audit entries) is about **3.5 KB**. With half an expense
per unit per month and 25% for PostgreSQL's free space and updated rows, a unit costs about
**60 KB a year on monthly rent** (230 KB on weekly rent). The audit log is about half of that.

Of 500 MB, about 11 MB is the empty schema; keeping 15% headroom leaves about **416 MB**,
which holds roughly **84,000 unit-months** of rent.

| Units | Monthly rent: per year → years to fill | Weekly rent: per year → years to fill |
|---|---|---|
| 25 | 1.5 MB → 280+ | 5.6 MB → 74 |
| 50 | 3.0 MB → 140 | 11 MB → 37 |
| 100 | 5.9 MB → 70 | 22 MB → 18 |
| 200 | 12 MB → 35 | 45 MB → 9 |
| 500 | 30 MB → 14 | 112 MB → 4 |
| 1,000 | 59 MB → 7 | 225 MB → 2 |

Tenants, properties, units and leases are negligible (thousands of them fit in 1 MB).

**Files are the real limit, not the database.** Uploaded receipts and agreements are not stored
in the database. A phone photo of a receipt is often 1–3 MB; at 50 units with one photo a
month, that is about 0.9 GB a year, more than a 1 GB free file allowance. Photos would need
shrinking before upload (to about 200 KB) or a larger store such as Cloudflare R2 (10 GB free).
