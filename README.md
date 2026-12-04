# Rent Register — Rental Income & Property Management System

Private application for a property owner and their staff: properties, units, tenants,
rent schedules, manually recorded payments, expenses, deposits and financial reports.
One API and one database serve the web app and the Android/iOS app.

- **Plan, schema and business rules:** [docs/PLAN.md](docs/PLAN.md)
- **API reference:** [docs/API.md](docs/API.md)
- **Deployment:** [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) · **Free hosting and upkeep:** [docs/FREE_HOSTING.md](docs/FREE_HOSTING.md)
- **Google Sheets mirror:** [docs/GOOGLE_SHEETS.md](docs/GOOGLE_SHEETS.md)
- **Mobile app:** [apps/mobile/README.md](apps/mobile/README.md)

## Status

| Phase | Scope | State |
|---|---|---|
| 1 | Architecture, schema, sign-in, roles, audit log | Done, tested |
| 2 | Properties, units, tenants, leases, attachments | Done, tested |
| 3 | Rent schedule engine, payments, partial payments, tenant ledger | Done, tested |
| 4 | Expenses, security deposits, rent revisions, schedule changes | Done, tested |
| 5 | Payment analytics, dashboard and charts, PDF/Excel | Done, tested |
| 6 | Mobile app (Expo) | Built and bundles for both platforms; **not yet run on a device** |
| 7 | Security review, performance, deployment | Done; production image verified locally |
| + | Business currency (18 currencies), Google Sheets mirror | Done, tested; Sheets needs your Google service account to go live |

## Layout

```
apps/api          Express + Prisma REST API (also serves the web build in production)
apps/web          React + Vite + Tailwind + Recharts
apps/mobile       Expo + Expo Router (Android and iOS)
packages/shared   Rent engine, money and date maths, permissions, validation schemas
deploy/           Production compose file, Caddy (HTTPS), backup job
docs/             Plan, API reference, deployment guide
```

## Local setup

Needs Node 22+, pnpm 9 and Docker Desktop running.

```bash
pnpm install
```

```bash
pnpm db:up
```

Create `apps/api/.env` from `apps/api/.env.example` (set `JWT_ACCESS_SECRET` and the
`SEED_OWNER_*` values), then:

```bash
pnpm db:deploy
```

```bash
pnpm db:seed
```

## Running it

```bash
pnpm dev:api
```

```bash
pnpm dev:web
```

Open http://localhost:5173 and sign in as the owner. To fill the books with a sample
portfolio (only works while no property exists), with the API running:

```bash
pnpm db:demo
```

| Command | What it does |
|---|---|
| `pnpm db:up` / `pnpm db:down` | Start / stop the local PostgreSQL container (port **5434**) |
| `pnpm dev:api` | API with reload on http://localhost:4100 |
| `pnpm dev:web` | Web app on http://localhost:5173 (proxies `/api` to the API) |
| `pnpm --filter @rental/mobile start` | Expo dev server for the phone app |
| `pnpm test` | Every test (needs the database container) |
| `pnpm typecheck` | Type-check every package |
| `pnpm db:migrate` | Create and apply a migration after editing `schema.prisma` |

Ports were chosen to stay clear of other projects on this machine (4000 and 5433 are in use).

## Tests

| Suite | Covers |
|---|---|
| `packages/shared` | Dates, leap years, month ends, money, schedule engine, status engine, allocation, reliability score, schemas |
| `apps/api` | Every endpoint against a real PostgreSQL test database: roles, staff scoping, payments, reversals, ledger, revisions, deposits, expenses, dashboard figures, exports, uploads, security |

Tests run against the separate `rental_test` database and refuse to run against
anything that is not a local `*_test` database.

## Currency and Google Sheets

- **Currency:** Settings → System → Currency. One currency for the whole business; it
  changes how every amount is shown (web, phone, PDF, Excel, the Sheet) and never converts
  stored amounts.
- **Google Sheets:** Settings → Google Sheets copies the books into a Sheet every 15 minutes,
  one way. Setup needs a free Google service account key: [docs/GOOGLE_SHEETS.md](docs/GOOGLE_SHEETS.md).

## Hosting

- **Free, no server to run:** Render + Supabase, with uploads and nightly database backups in
  Supabase Storage: [docs/DEPLOY_RENDER_SUPABASE.md](docs/DEPLOY_RENDER_SUPABASE.md).
- **Your own Linux server or a free Oracle VM:** [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- Options and what fits in 500 MB: [docs/FREE_HOSTING.md](docs/FREE_HOSTING.md).

## Conventions that matter

- **Money** is `NUMERIC(14,2)` in the database, a decimal string in JSON, integer paise in code. Never a float.
- **Calendar dates** are `YYYY-MM-DD` strings, never passed through `new Date()`. "Today" is the date in the business timezone.
- **Financial rows are never deleted** — reversed, voided, waived or cancelled instead. Database triggers enforce it.
- **Permissions are enforced by the API**; the apps only hide what you cannot use.
- **Every financial or tenant change writes an audit entry** in the same transaction.
- Hand-written SQL in migrations is marked `MANUAL`; Prisma does not track it.

## Note on the project location

This folder is inside OneDrive. OneDrive tries to sync `node_modules` (tens of thousands
of files), which is slow and can lock files; it also stops file-watching from working
reliably (the API's `--watch` mode stalls here). Exclude `node_modules` from sync or move
the project outside OneDrive.
