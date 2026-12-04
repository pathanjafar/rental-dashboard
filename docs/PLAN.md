# Rental Income & Property Management System — Implementation Plan

Status: **approved 15 Nov 2026. All seven phases implemented (17 Nov 2026). The mobile app
compiles and bundles for Android and iOS but has not yet been run on a device.**
Decisions taken are recorded in [section 11](#11-decisions). Where the Phase 1 build
differs from this plan, the difference is listed in [section 13](#13-phase-1-as-built).

---

## 1. Existing project analysis

| Item | Finding |
|---|---|
| Working folder | `rental dashboard/` — **empty** (0 files) |
| Git | Not a git repository |
| Existing frontend / backend / DB / ORM / auth | None — nothing to reuse, nothing to overwrite |
| Machine toolchain | Node 24.7, npm 11.5, pnpm 9.15, git 2.53, Java 11 |
| PostgreSQL | v18 Windows service installed but **stopped**; nothing listening on 5432 |
| Docker | Installed, daemon **not running** |
| Android SDK (`adb`) | Not on PATH — needed only in Phase 6 |

Conclusion: clean-slate build using the stack named in the brief.

---

## 2. Proposed system architecture

One backend and one database serve web, Android and iOS.

```
                 ┌──────────────┐   ┌────────────────────┐
                 │  Web (React) │   │ Mobile (Expo / RN) │
                 └──────┬───────┘   └─────────┬──────────┘
                        │   HTTPS, JSON, JWT  │
                        └──────────┬──────────┘
                          ┌────────▼─────────┐
                          │  REST API /api/v1 │  Express + TypeScript
                          │  routes → controllers → services → Prisma
                          │  domain/ = pure business rules (no I/O)
                          └───┬──────────┬───┘
                   ┌──────────▼──┐   ┌───▼───────────────┐
                   │ PostgreSQL  │   │ File storage       │
                   │ (Prisma)    │   │ (S3-compatible)    │
                   └─────────────┘   └────────────────────┘
```

### Monorepo layout (pnpm workspaces)

```
apps/
  api/        Express API, Prisma schema + migrations, tests
  web/        React + Vite + Tailwind + TanStack Query + Recharts
  mobile/     Expo + React Native + NativeWind            (Phase 6)
packages/
  shared/     Zod schemas, enums, API types, LocalDate + Money helpers,
              status engine, schedule engine  → imported by api, web, mobile
docs/         This plan, API documentation
```

Putting the rule engines (schedule, status, allocation maths) in `packages/shared` as pure
functions means the API is the single authority, while web and mobile can show the same
previews ("this lease will generate these dues") without re-implementing the rules.

### API layering

| Layer | Responsibility |
|---|---|
| `routes` | URL → middleware chain (authenticate, authorize, validate) → controller |
| `controllers` | Parse request, call one service, shape response. No business logic. |
| `services` | Use cases; own the database transaction; write audit entries |
| `domain` (shared) | Pure functions: schedule generation, status, allocation, proration, reliability score |
| `prisma` | Data access |
| cross-cutting | Zod validation, central error handler, request id, rate limit on auth, audit logger |

### Key technical decisions

| Topic | Decision | Why |
|---|---|---|
| Money | `NUMERIC(14,2)` in DB, `Decimal` in code, **strings** in JSON | No floating-point drift |
| Calendar dates | `DATE` columns, `YYYY-MM-DD` strings end to end, a `LocalDate` helper | Due dates never shift through UTC conversion |
| "Today" | Computed in a configurable business timezone (default `Asia/Kolkata`) | Overdue flips at local midnight, not UTC |
| Timestamps | `TIMESTAMPTZ` | Audit trail is unambiguous |
| Status | **Derived** by one function, not stored | Upcoming → Due Today → Overdue changes with time; a stored value goes stale |
| Financial rows | Never deleted; reversed/voided with reason and actor | Audit requirement |
| Auth | Short-lived access JWT (15 min) + rotating refresh token (hashed in DB, reuse detection) | Works for web and mobile; revocable |
| Token storage | Web: refresh token in httpOnly cookie. Mobile: `expo-secure-store` | No secrets readable by page scripts |
| Passwords | argon2id | Current best practice |
| Files | `StorageProvider` interface; local-disk driver for dev, S3-compatible for prod | No cloud account needed to start; no rewrite later |
| Notifications (future) | Services emit domain events (`payment.recorded`, `obligation.overdue`, `lease.expiring`); a `notification_outbox` table + channel adapters (push / WhatsApp / email) plug in later | Phase-1 code needs no change when notifications arrive |
| Background work | Daily in-process job: extend rent obligations to the horizon | Simple; no queue infrastructure needed at this scale |

---

## 3. Database ER diagram

```mermaid
erDiagram
    users ||--o{ refresh_tokens : has
    users ||--o{ user_permission_overrides : has
    users ||--o{ user_property_access : "staff scope"
    properties ||--o{ user_property_access : ""
    properties ||--o{ units : contains
    units ||--o{ leases : "occupancy history"
    tenants ||--o{ leases : signs
    leases ||--o{ rent_schedules : "cadence versions"
    leases ||--o{ rent_revisions : "amount history"
    leases ||--o{ rent_obligations : generates
    rent_schedules ||--o{ rent_obligations : ""
    rent_revisions ||--o{ rent_obligations : "priced by"
    tenants ||--o{ payments : makes
    payments ||--o{ payment_allocations : "split into"
    rent_obligations ||--o{ payment_allocations : "settled by"
    payments |o--o| payments : "corrects"
    leases ||--o| security_deposits : holds
    security_deposits ||--o{ security_deposit_transactions : movements
    tenants ||--o{ ledger_adjustments : ""
    rent_obligations |o--o{ ledger_adjustments : ""
    expense_categories ||--o{ expenses : classifies
    properties |o--o{ expenses : ""
    units |o--o{ expenses : ""
    users ||--o{ audit_logs : actor
    users ||--o{ attachments : uploads
```

`attachments` and `audit_logs` reference their subject polymorphically
(`entity_type` + `entity_id`), so they are not drawn against every table.

---

## 4. Complete database schema

Every table has `id UUID PK`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ` unless noted.
"soft" = has `deleted_at TIMESTAMPTZ NULL`. Money = `NUMERIC(14,2)`.

### Identity and access

| Table | Columns | Constraints / indexes |
|---|---|---|
| **users** (soft) | name, email, phone?, password_hash, role `OWNER\|ADMIN\|STAFF`, is_active, last_login_at? | UNIQUE(email) |
| **refresh_tokens** | user_id→users, token_hash, family_id, expires_at, revoked_at?, replaced_by_id?, user_agent?, ip? | UNIQUE(token_hash); IDX(user_id), IDX(family_id) |
| **user_permission_overrides** | user_id→users, permission (text key), granted bool | PK(user_id, permission) |
| **user_property_access** | user_id→users, property_id→properties | PK(user_id, property_id) |

Roles are a fixed enum and the default role→permission matrix lives in code (section 6);
`user_permission_overrides` lets the owner grant or revoke individual permissions per user
(e.g. give one admin report access). This replaces separate `roles` / `permissions` tables,
which add joins but no capability when the three roles are fixed.

### Property

| Table | Columns | Constraints / indexes |
|---|---|---|
| **properties** (soft) | name, type `RESIDENTIAL\|COMMERCIAL\|SHOP\|APARTMENT\|ROOM\|CUSTOM`, custom_type?, address_line1, address_line2?, city?, state?, postal_code?, description?, is_active, created_by→users | IDX(name) |
| **units** (soft) | property_id→properties, name, unit_number, default_rent, status `VACANT\|OCCUPIED\|UNAVAILABLE`, description? | UNIQUE(property_id, unit_number) — an archived unit keeps its number reserved, so its history is never confused with a new unit; IDX(property_id, status) |

Unit `status` is maintained inside the same transaction that activates or ends a lease.
Historical occupancy is the unit's list of leases — it is never overwritten.

### Tenancy

| Table | Columns | Constraints / indexes |
|---|---|---|
| **tenants** (soft) | full_name, phone, email?, address?, id_type?, id_number?, notes?, is_active | IDX(phone), IDX(full_name) |
| **leases** | tenant_id→tenants, unit_id→units, start_date DATE, end_date DATE?, status `DRAFT\|ACTIVE\|ENDED\|TERMINATED`, grace_days int, deposit_amount, move_out_date DATE?, termination_reason?, generated_through DATE?, notes?, created_by | **EXCLUDE**: no two ACTIVE leases on one unit with overlapping date ranges; IDX(tenant_id), IDX(unit_id, status) |
| **rent_schedules** | lease_id→leases, frequency `WEEKLY\|EVERY_15_DAYS\|MONTHLY\|CUSTOM`, interval_unit `DAY\|WEEK\|MONTH`, interval_count int, cycle_anchor_date DATE, first_due_date DATE, effective_from DATE, effective_to DATE?, created_by | IDX(lease_id, effective_from) |
| **rent_revisions** | lease_id→leases, effective_date DATE, amount, previous_amount?, reason?, created_by | UNIQUE(lease_id, effective_date) |

A tenant may hold many leases (several units, or successive agreements). The opening rent is
stored as revision #0 with `effective_date = start_date`, so "rent on date D" is always one
lookup: the latest revision with `effective_date <= D`.

### Rent and payments

| Table | Columns | Constraints / indexes |
|---|---|---|
| **rent_obligations** | lease_id, tenant_id, unit_id, schedule_id, revision_id, period_start DATE, period_end DATE, due_date DATE, expected_amount, paid_amount (cache), grace_days (snapshot), is_prorated, settled_on DATE?, override `WAIVED\|CANCELLED`?, override_reason?, override_by? | **UNIQUE(lease_id, period_start)**; CHECK(paid_amount >= 0 AND paid_amount <= expected_amount); IDX(due_date), IDX(tenant_id, due_date), IDX(unit_id) |
| **payments** | receipt_no, tenant_id, lease_id?, property_id, unit_id, amount, payment_date DATE, method `CASH\|UPI\|BANK_TRANSFER\|OTHER`, reference?, notes?, status `POSTED\|REVERSED`, reversed_at?, reversed_by?, reversal_reason?, corrects_payment_id?→payments, idempotency_key, created_by | UNIQUE(receipt_no); **UNIQUE(idempotency_key)**; CHECK(amount > 0); IDX(tenant_id, payment_date), IDX(payment_date) |
| **payment_allocations** | payment_id→payments, obligation_id→rent_obligations, amount, reversed_at? | UNIQUE(payment_id, obligation_id); CHECK(amount > 0); IDX(obligation_id) |
| **ledger_adjustments** | tenant_id, lease_id?, obligation_id?, type `OPENING_BALANCE\|CHARGE\|CREDIT`, amount, adjustment_date DATE, reason, status `POSTED\|VOIDED`, created_by | IDX(tenant_id, adjustment_date) |

`outstanding = expected_amount - paid_amount`. `paid_amount` is a cache that is always
**recomputed** from live allocations inside the payment transaction (never incremented), so
it cannot drift.

### Deposits and expenses

| Table | Columns | Constraints / indexes |
|---|---|---|
| **security_deposits** | lease_id→leases, agreed_amount | UNIQUE(lease_id) |
| **security_deposit_transactions** | deposit_id, type `RECEIVED\|DEDUCTION\|REFUND`, amount, txn_date DATE, method?, reference?, reason?, status `POSTED\|VOIDED`, created_by | CHECK(amount > 0); IDX(deposit_id, txn_date) |
| **expense_categories** | name, is_system, is_active | UNIQUE(name) |
| **expenses** | title, amount, category_id, scope `PROPERTY\|UNIT\|GENERAL`, property_id?, unit_id?, expense_date DATE, method, vendor?, description?, status `POSTED\|VOIDED`, void_reason?, voided_by?, created_by | CHECK(scope matches which of property_id / unit_id are set); IDX(expense_date), IDX(property_id, expense_date), IDX(category_id) |

Deposit balance = RECEIVED − DEDUCTION − REFUND. Deposits live in their own tables and are
never included in any rental-income query.

### Supporting

| Table | Columns | Constraints / indexes |
|---|---|---|
| **attachments** (soft) | entity_type, entity_id, kind `AGREEMENT\|RECEIPT\|ID_PROOF\|OTHER`, file_name, mime_type, size_bytes, storage_key, uploaded_by | IDX(entity_type, entity_id) |
| **audit_logs** (append-only, no updated_at) | actor_id?, action, entity_type, entity_id, before JSONB?, after JSONB?, ip?, user_agent?, request_id? | IDX(entity_type, entity_id), IDX(actor_id, created_at), IDX(created_at) |
| **settings** | key PK, value JSONB | timezone, currency, default grace days, generation horizon |

---

## 5. API endpoint list

Base path `/api/v1`. All routes except login/refresh require a valid access token. List
endpoints take `page`, `pageSize`, `search`, `sort` and return `{ data, meta: { total, page, pageSize } }`.
Errors: `{ error: { code, message, details? } }`.

| Area | Endpoints |
|---|---|
| **Auth** | `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `GET /auth/me` · `POST /auth/change-password` |
| **Users** (owner) | `GET /users` · `POST /users` · `GET /users/:id` · `PATCH /users/:id` · `POST /users/:id/deactivate` · `PUT /users/:id/permissions` · `PUT /users/:id/property-access` |
| **Properties** | `GET /properties` · `POST /properties` · `GET /properties/:id` · `PATCH /properties/:id` · `DELETE /properties/:id` (soft) · `GET /properties/:id/summary` |
| **Units** | `GET /properties/:id/units` · `POST /properties/:id/units` · `GET /units/:id` · `PATCH /units/:id` · `DELETE /units/:id` (soft) · `GET /units/:id/occupancy-history` |
| **Tenants** | `GET /tenants` · `POST /tenants` · `GET /tenants/:id` · `PATCH /tenants/:id` · `POST /tenants/:id/deactivate` |
| **Leases** | `GET /leases` · `POST /leases` · `GET /leases/:id` · `PATCH /leases/:id` · `POST /leases/:id/activate` · `POST /leases/:id/end` · `POST /leases/preview-schedule` |
| **Schedule** | `GET /leases/:id/schedules` · `POST /leases/:id/schedules` (new cadence version, with preview) · `POST /leases/:id/generate-obligations` |
| **Rent revisions** | `GET /leases/:id/revisions` · `POST /leases/:id/revisions` (with preview of affected dues) · `DELETE /leases/:id/revisions/:rid` (future-dated only) |
| **Obligations** | `GET /obligations` (filter: status, date range, property, unit, tenant) · `GET /obligations/:id` · `POST /obligations/:id/waive` · `POST /obligations/:id/cancel` |
| **Payments** | `GET /payments` · `POST /payments` (requires `Idempotency-Key`) · `GET /payments/:id` · `POST /payments/:id/reverse` · `POST /payments/:id/correct` · `POST /payments/:id/allocate` (apply unallocated credit) |
| **Ledger** | `GET /tenants/:id/ledger` · `GET /tenants/:id/ledger/export?format=pdf\|xlsx` · `POST /tenants/:id/adjustments` · `POST /adjustments/:id/void` |
| **Deposits** | `GET /leases/:id/deposit` · `POST /leases/:id/deposit/transactions` · `POST /deposit-transactions/:id/void` |
| **Expenses** | `GET /expenses` · `POST /expenses` · `GET /expenses/:id` · `PATCH /expenses/:id` · `POST /expenses/:id/void` · `GET /expense-categories` · `POST /expense-categories` · `PATCH /expense-categories/:id` |
| **Attachments** | `POST /attachments` (multipart) · `GET /attachments/:id` · `GET /attachments/:id/download` · `DELETE /attachments/:id` (soft) |
| **Dashboard** | `GET /dashboard/summary` · `GET /dashboard/charts/expected-vs-collected` · `…/property-income` · `…/expenses` · `…/occupancy` · `…/status-distribution` · `…/outstanding-trend` · `…/tenant-performance` |
| **Analytics** | `GET /analytics/tenants` · `GET /analytics/tenants/:id` |
| **Reports** | `GET /reports/property/:id` · `GET /reports/rent-roll` · `GET /reports/export?type=…&format=pdf\|xlsx` |
| **Audit / settings** | `GET /audit-logs` · `GET /settings` · `PATCH /settings` |
| **Docs / health** | `GET /docs` (OpenAPI, generated from the Zod schemas) · `GET /health` |

Dashboard, analytics and report endpoints accept `from`, `to`, `preset`
(`today|this_week|this_month|last_month|this_year|custom`), `propertyId`, `unitId`, `tenantId`.

---

## 6. User role and permission matrix

Enforced in API middleware on every route. Frontend visibility only mirrors it.

| Permission | OWNER | ADMIN | STAFF |
|---|:-:|:-:|:-:|
| Manage staff users, roles, overrides | ✅ | ❌ | ❌ |
| System settings | ✅ | ❌ | ❌ |
| View audit log | ✅ | ❌ | ❌ |
| Properties & units: create / edit / archive | ✅ | ✅ | ❌ |
| Properties & units: view | ✅ all | ✅ all | ✅ assigned only |
| Tenants: create | ✅ | ✅ | ✅ |
| Tenants: edit / deactivate | ✅ | ✅ | ❌ |
| Tenants: view | ✅ all | ✅ all | ✅ on assigned properties |
| Leases: create / activate / end | ✅ | ✅ | ❌ |
| Rent revision, schedule change | ✅ | ✅ | ❌ |
| Payments: record | ✅ | ✅ | ✅ assigned properties |
| Payments: reverse / correct | ✅ | ✅ | ❌ |
| Waive / cancel an obligation | ✅ | ✅ | ❌ |
| Expenses: record | ✅ | ✅ | ✅ assigned properties |
| Expenses: edit / void | ✅ | ✅ | ❌ |
| Security deposit transactions | ✅ | ✅ | ❌ |
| Tenant ledger: view | ✅ | ✅ | ✅ permitted tenants |
| Financial dashboard & reports | ✅ | ⚙️ owner-granted | ❌ |
| Tenant analytics | ✅ | ⚙️ owner-granted | ❌ |

⚙️ = off by default, switched on per user through `user_permission_overrides`.
Staff scoping is applied in the query (`WHERE property_id IN assigned`), so an unassigned
record returns 404 rather than leaking that it exists.

**Audited actions:** login / failed login, user and permission changes, tenant create/edit,
lease activate/end, rent revision, schedule change, payment create/reverse/correct,
obligation waive/cancel, expense create/edit/void, deposit transactions, settings changes.
Each entry stores actor, timestamp, before and after values.

---

## 7. Rent calculation business rules

**Inputs:** lease start date, optional end date, cadence (unit + count), cycle anchor date,
first due date, rent revisions, grace days.

1. **Cadence.** Weekly = 7 days. Every 15 days = 15 days. Monthly = 1 calendar month.
   Custom = any N days, N weeks or N months.
2. **Periods are computed from the anchor, not from the previous period:**
   `period_k.start = anchor + k × interval`. This prevents drift — Jan 31 → Feb 28 (29 in a
   leap year) → **Mar 31**, not Mar 28.
3. **Month-end clamp.** If the anchor day does not exist in a month, use that month's last day.
4. **Due date** of period *k* = `first_due_date + k × interval` with the same clamp, so the
   gap between period start and due date (rent in advance or in arrears) is preserved.
5. **Partial first period.** If the cycle anchor differs from the lease start (e.g. tenant
   moves in on the 17th but cycles run from the 1st), the first obligation covers
   start → day before next cycle boundary and is prorated.
6. **Partial last period.** If the lease ends mid-cycle, the last obligation ends on the end
   date and is prorated.
7. **Proration** = `rent × days occupied ÷ days in that full period`, rounded half-up to 2
   decimals. *(Method is an open decision — see section 11.)*
8. **Rent amount** for a period = the revision in force on `period_start`. If a revision
   takes effect in the middle of a period that has not been generated yet, the amount is
   blended by days at the old and new rate.
9. **Generation is idempotent.** Obligations are created up to a rolling horizon (default:
   60 days ahead, or lease end). `UNIQUE(lease_id, period_start)` plus insert-if-absent makes
   repeat runs and concurrent runs harmless. The generator **never updates** an existing row.
10. **Rent revision vs existing obligations.**
    - Paid or partially paid obligations: never changed.
    - Past-due unpaid obligations: never changed.
    - Already-generated *future, unpaid* obligations on or after the effective date: shown in
      a preview; they change only when the user explicitly confirms, and the change is audited.
11. **Schedule change.** Closes the current `rent_schedules` row and opens a new one from the
    effective date. Existing obligations keep their dates. Future unpaid ones that no longer
    fit are listed for explicit cancel-and-regenerate; cancelled rows stay in history.
12. **Early termination.** Obligations wholly after the move-out date with no payments become
    `CANCELLED`. One that straddles it is prorated via an explicit, audited adjustment.

### Payment status engine (single shared function)

Evaluated against "today" in the business timezone. `grace_end = due_date + grace_days`.

| Condition (first match wins) | Status |
|---|---|
| override = CANCELLED | Cancelled |
| override = WAIVED | Waived |
| outstanding = 0 and settled_on ≤ grace_end | Paid On Time |
| outstanding = 0 and settled_on > grace_end | Paid Late |
| paid > 0 and outstanding > 0 | Partially Paid (+ `isOverdue` when today > grace_end) |
| today < due_date | Upcoming |
| today = due_date | Due Today |
| due_date < today ≤ grace_end | Pending |
| today > grace_end | Overdue |

`settled_on` = the payment date on which cumulative allocations first reached the expected
amount. `late_days = settled_on − due_date`; `late_days_beyond_grace = settled_on − grace_end`.
Brief's example: due 5 Nov, grace 3 → grace ends 8 Nov; paid 12 Nov → **Paid Late**,
7 days after due, **4 beyond grace**. It stays late permanently because `settled_on` is a
stored fact.

---

## 8. Payment allocation logic

All steps run in **one database transaction** with the target obligations row-locked.

1. Validate: amount > 0, tenant/unit/lease consistent, staff user has access to the property.
2. **Idempotency:** the client sends a unique `Idempotency-Key`. A repeat returns the original
   payment instead of creating a second one. A soft warning is also raised if the same tenant,
   amount, date and reference already exist.
3. Insert the `payments` row with a sequential receipt number.
4. **Allocate:**
   - *Targeted* — the user picked an obligation: allocate `min(amount, outstanding)`.
   - *Auto* — no obligation picked: allocate oldest due date first across the tenant's unpaid
     obligations.
   - Each allocation ≤ that obligation's outstanding; total allocations ≤ payment amount.
5. **Excess** stays on the payment as *unallocated tenant credit* (an advance). It appears in
   the ledger and can be applied to a later obligation. It is never silently spread.
6. Recompute each touched obligation's `paid_amount` from its live allocations. If outstanding
   reaches 0, set `settled_on`.
7. Write the audit entry; emit `payment.recorded`.

**Brief's example:** ₹10,000 due; ₹5,000 on 5 Nov → Partially Paid, ₹5,000 outstanding;
₹3,000 on 10 Nov → Partially Paid, ₹2,000; ₹2,000 on 15 Nov → outstanding ₹0, `settled_on`
15 Nov, Paid On Time or Paid Late depending on the due date and grace. Three payment rows,
three allocation rows.

**Reversal:** payment → `REVERSED` with reason and actor; its allocations are marked reversed;
affected obligations are recomputed (`settled_on` cleared or recalculated). No row is deleted.
**Correction** = reverse + new payment linked through `corrects_payment_id`.

**Income rule:** collected rent = sum of `POSTED` payments by `payment_date`. Expected rent =
sum of obligation `expected_amount` by `due_date`. The two are never mixed, and deposits are
in neither.

### Reliability score (deterministic, fully explained in the UI)

Calculated over the tenant's last 12 obligations that are settled or overdue.

| Component | Weight | Formula |
|---|---|---|
| On-time rate | 60% | obligations settled within grace ÷ total |
| Delay | 25% | `1 − min(avg days beyond grace, 30) ÷ 30` |
| Clean balance | 15% | share of periods that never carried an overdue balance |

Score = weighted sum × 100. Labels: *consistently late* (≥3 late in a row, or ≥50% of the
last 6), *pays early* (settled before the due date in ≥70%), *repeated outstanding* (≥3 of
the last 6 carried an overdue balance), *improving / declining* (average delay of the last 3
vs the 3 before, changed by more than 2 days). Tenants with fewer than 3 obligations show
"not enough history" instead of a score.

---

## 9. Dashboard design plan

**Filter bar** (applies to everything below): date preset or custom range · property · unit · tenant.

**KPI row 1 — portfolio:** properties · units · occupied · vacant · active tenants · occupancy %.
**KPI row 2 — money in range:** expected rent · collected · outstanding · overdue · expenses · net cash flow.

| Chart | Form | Source |
|---|---|---|
| Expected vs collected, by month | Grouped bars | obligations by `due_date` vs payments by `payment_date` |
| Income by property | Horizontal bars | payments grouped by property |
| Expenses by month, by category | Stacked bars | expenses by `expense_date` |
| Occupancy | Donut + per-property bars | units by status |
| Payment status distribution | Donut | status engine over obligations in range |
| Tenant payment performance | Ranked table with score bar | reliability score |
| Outstanding rent trend | Line | month-end outstanding balance |

Below the charts: **Needs attention** — overdue list, due today, leases ending within 60 days,
each with a one-tap "record payment". Every tile and chart has loading, empty and error states.

**Mobile:** same endpoints; KPI cards in a 2-column grid, charts in a swipeable stack, and a
persistent **+ Payment** button. Quick entry: pick tenant → open dues are pre-listed →
amount prefilled with the outstanding → method → save. Target: under 10 seconds.

---

## 10. Phase-wise implementation plan

Each phase ends with: what was built, files created/changed, migration details, test results,
known gaps. Nothing is called done unless implemented and tested.

| Phase | Scope | Tests added |
|---|---|---|
| **1** | Monorepo, shared package, API skeleton, full Prisma schema + first migration, auth (login / refresh rotation / logout), users, roles + permission middleware, audit log, error handling, seed owner account | Auth flow, role-based permissions (#16), LocalDate and timezone handling (#18) |
| **2** | Properties, units, tenants, leases (draft → active → ended), occupancy history, attachments, web app shell + these screens | Property (#1), unit (#2), tenant assignment (#3), no-overlap rule |
| **3** | Schedule engine, obligation generation, status engine, payments + allocation + reversal, tenant ledger, web screens | Schedule (#4–8), partial and multiple payments (#9–10), overdue and grace (#11–12), reversals (#13), ledger (#15) |
| **4** | Expenses and categories, security deposits, rent revisions and schedule changes with previews | Expense maths (#14), revisions (#17), deposit balance |
| **5** | Reliability analytics, dashboard and charts, filters, PDF and Excel export | Score determinism, dashboard totals reconcile with the ledger |
| **6** | Expo app: auth, dashboard, properties, tenants, quick payment, expenses, ledger, analytics | Component tests; manual run on Android emulator and iOS |
| **7** | Security review, load test on list and dashboard queries, index tuning, deployment guide, backups | Smoke tests against the deployed build |

---

## 11. Decisions

| # | Decision | Outcome | Decided by |
|---|---|---|---|
| 1 | Local database | PostgreSQL 17 in a Docker container, host port 5433. The installed PostgreSQL 18 service is not used | Owner, 15 Nov 2026 |
| 2 | Proration of partial periods | Actual days: `rent × days occupied ÷ days in that period` | Owner, 15 Nov 2026 |
| 3 | Payment larger than the dues | Excess is kept as tenant advance credit | Owner, 15 Nov 2026 |
| 4 | Git | Not initialised | Owner, 15 Nov 2026 |
| 5 | File storage in production | S3-compatible, local disk in development | Default — not yet confirmed |
| 6 | Business timezone and currency | `Asia/Kolkata`, INR; both changeable in settings | Default — not yet confirmed |

## 12. Risks noted up front

- **Toolchain is very new** (Prisma 8 RC, TypeScript 7, Expo 58 are the current `latest`).
  Versions will be pinned to stable releases and checked against current documentation
  rather than assumed.
- **iOS builds need a Mac or Expo's cloud build service** — this is a Windows machine. iOS
  can be exercised through Expo Go on a physical iPhone; store builds need EAS.
- **Offline entry on mobile** is not in the brief and is not planned; payment entry needs a
  connection.

## 13. Phase 1 as built

**Versions in use:** Node 24, TypeScript 7.0, Express 5.3, Prisma 7.10 (8.0 is still a
release candidate), Zod 4.6, Vitest 5.1, PostgreSQL 17.

**Differences from the plan above**

| Plan said | Built | Why |
|---|---|---|
| `POST /users/:id/deactivate` | `PATCH /users/:id` with `{ isActive }` | One update route covers it |
| — | `POST /users/:id/reset-password` added | The owner needs a way to help staff who lose a password |
| `GET /docs` OpenAPI generated from Zod | Hand-written [API.md](API.md) | Generation deferred until there are enough endpoints to justify it |
| Unit number unique among non-deleted units | Unique including archived units | Simpler and safer for history |
| `DELETE` blocked only by convention | Database triggers reject `DELETE` on obligations, payments, allocations, adjustments, deposit transactions and expenses; `audit_logs` rejects `UPDATE` and `DELETE` | Enforces "never silently delete" below the application |

**Not yet built from Phase 1's edges:** a production build step for the API (it runs
through `tsx`), and scheduled clean-up of expired refresh tokens. Both belong to Phase 7.

## 14. Phases 2–7 as built

**Differences from the plan above**

| Plan said | Built | Why |
|---|---|---|
| `UNIQUE(lease_id, period_start)` on obligations | `UNIQUE(schedule_id, period_start)` (migration 2) | When the billing cadence changes, the new schedule may bill a period starting on the same day as a cancelled obligation of the old one; the old row is kept |
| Status filters computed in code | Status rules also expressed in SQL for filtering and paging | Lists of thousands of obligations page in the database; a test checks the SQL and the engine agree for every status on several dates |
| Payment status donut, occupancy donut | A status table with counts, amounts and shares; occupancy as meters per property | Exact figures read better than angles for a handful of categories |
| Mobile UI with NativeWind | React Native `StyleSheet`, same colour tokens as the web | Avoids a Babel/Tailwind toolchain in the Expo build; no visual difference |
| Mobile: every module | Mobile covers the daily work (overview, rent due, quick payment, tenants and ledger, payments, add expense, properties, payment behaviour). Leases, rent changes, corrections, staff and settings are web-only | Those are occasional desk tasks with long forms and previews |
| API on 4000, DB on 5433 | API on 4100, DB on 5434 | Another project on this machine uses 4000 and 5433 |
| Separate web hosting | The API serves the web build in production (one origin) | No CORS in production; the SameSite=Strict refresh cookie works without exceptions |

**Testing requirements from the brief, and where each is covered**

| # | Requirement | Tests |
|---|---|---|
| 1 | Property creation | `apps/api/test/phase2-property-tenant-lease.test.ts` › properties |
| 2 | Unit creation | phase2 › units |
| 3 | Tenant assignment | phase2 › leases: assigning a tenant to a unit; when a tenant leaves |
| 4 | Rent schedule generation | `packages/shared/test/schedule.test.ts`; phase3 › generated from the lease |
| 5 | Weekly rent | schedule.test › weekly rent; phase3 › weekly, 15-day and custom |
| 6 | Monthly rent | schedule.test › monthly rent |
| 7 | Custom frequency | schedule.test › every-15-days and custom intervals |
| 8 | Month-end handling | schedule.test › month-end handling; local-date.test › recurring intervals |
| 9 | Partial payments | status-allocation.test › partial payments; phase3 › the brief's example |
| 10 | Multiple payments on one obligation | phase3 › three part-payments settle one month's rent |
| 11 | Overdue calculation | status-allocation.test › by date; phase3 › status follows the date |
| 12 | Grace period | phase3 › the brief's grace example; status-allocation.test |
| 13 | Payment reversals | phase3 › reversals and corrections |
| 14 | Expense calculations | phase4 › expenses; phase5 › dashboard summary |
| 15 | Tenant ledger accuracy | phase3 › tenant ledger (including the reconciliation test); phase5 › reconciles with the tenant ledgers |
| 16 | Role-based permissions | `users-rbac.test.ts`; staff-scope tests in phases 2–5 |
| 17 | Historical rent revisions | phase4 › rent revisions |
| 18 | Timezone and date handling | local-date.test; schema-integrity › calendar dates; phase3 › midnight in India, not UTC |

**Phase 7 results**

- Dependency audit: `uuid` (via the Excel library) forced to the fixed 11.1.1. Three
  advisories remain in Expo's build-time tooling (`picomatch`, `minimatch`); they run on
  the developer's machine only and no fixed release exists yet.
- Added: sign-in rate-limit test, hourly removal of long-expired refresh tokens,
  `Cache-Control: no-store` on every API response, oversized-body, SQL-text and id-format
  tests.
- Load test (10 concurrent clients, demo data): rent list 49 ms, dashboard summary 38 ms,
  tenant ledger 64 ms, analytics 34 ms average. The charts endpoint was 498 ms; the
  month-end outstanding calculation was moved from a per-row SQL lookup to one pass in
  memory, bringing it to 72 ms.
- Production: esbuild bundle, Docker image (non-root, applies migrations on start, health
  check), compose stack with Caddy HTTPS and nightly backups. Image built and run locally
  against the development database.

## 15. Additions (22 Nov 2026)

| Decision | Outcome | Decided by |
|---|---|---|
| Google Sheets | One-way mirror app → Sheet, every 15 minutes and on demand; nine tabs rewritten each time; tenant ID numbers excluded | Owner, 22 Nov 2026 |
| Google sign-in | Service account key on the server (path in `GOOGLE_SERVICE_ACCOUNT_KEY_FILE`), never in the database or repository | Owner, 22 Nov 2026 |
| Currency | One currency for the business, chosen in Settings from 18 two-decimal currencies; display only, no conversion | Owner, 22 Nov 2026 |
| Free hosting | Oracle Always Free VM recommended; see `docs/FREE_HOSTING.md` | Recommendation, not yet chosen |

Formatting moved from `Intl` to a hand-written formatter in `packages/shared/src/currency.ts` so the web
app, the phone (Hermes), PDF and Excel print every amount identically.

## 16. Free hosting on Render + Supabase (4 Dec 2026)

| Decision | Outcome | Decided by |
|---|---|---|
| Hosting | Render free web service (app) + Supabase free (database, file storage); `render.yaml`, guide in `docs/DEPLOY_RENDER_SUPABASE.md` | Owner, 4 Dec 2026 |
| Staying awake | External uptime check of `/health` every 5 minutes; `/health` queries the database, so it also counts as Supabase activity | Owner, 4 Dec 2026 |
| Files | `STORAGE_DRIVER=s3`: any S3-compatible store (Supabase Storage by default, Cloudflare R2 documented); local disk remains the default for development and the VM stack | Owner, 4 Dec 2026 |
| Backups | Nightly `pg_dump` (custom format, app schema + `btree_gist`) into the same store, 30 days kept, owner can run and download from Settings | Owner, 4 Dec 2026 |

How it was checked: the S3 store against a real S3 server (SeaweedFS, `test/s3-storage.test.ts`);
TLS to PostgreSQL in `require` and `verify` modes against a TLS-only server, including migrations,
the first-owner seed and `pg_dump` from the production image; a backup made by the production image
restored into an empty database with identical row counts, all 7 protection triggers and the
lease-overlap constraint. Not yet checked against real Render and Supabase accounts.
