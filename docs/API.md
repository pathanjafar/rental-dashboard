# API reference

Base URL: `/api/v1` · JSON in, JSON out · every endpoint below is implemented and tested.

Money is a decimal string (`"10000.00"`); calendar dates are `YYYY-MM-DD`. Staff see only
their assigned properties: anything outside them returns 404, not 403.

## Conventions

**Authentication.** Send `Authorization: Bearer <accessToken>` on every route except
login, refresh and logout. Access tokens last 15 minutes.

**Errors** always have this shape; `requestId` matches the `X-Request-Id` response header.

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [], "requestId": "…" } }
```

| Status | Codes | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `MALFORMED_REQUEST`, specific codes below | Input rejected; `details` lists `{ path, message }` per field |
| 401 | `AUTH_REQUIRED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `ACCOUNT_UNAVAILABLE`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN` | Not signed in. On `TOKEN_EXPIRED` call refresh and retry once |
| 403 | `FORBIDDEN` | Signed in but lacking the permission |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` | |
| 409 | `EMAIL_IN_USE`, `DUPLICATE`, `REFERENCE_CONFLICT` | |
| 429 | `RATE_LIMITED` | Too many failed sign-ins from one address (10 per 15 minutes) |
| 500 | `INTERNAL_ERROR` | Logged server-side with the `requestId` |

**Lists** accept `page` (default 1), `pageSize` (default 20, max 100) and `search`, and return:

```json
{ "data": [], "meta": { "total": 0, "page": 1, "pageSize": 20, "totalPages": 1 } }
```

## Health

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/health` *(no `/api/v1` prefix)* | none | `{ "status": "ok", "database": "ok" }` or 503 |

## Auth

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/auth/login` | none | `{ email, password, client?: "web" \| "mobile" }` | 200 session + tokens |
| POST | `/auth/refresh` | refresh token | web: none (cookie) · mobile: `{ refreshToken }` | 200 session + tokens |
| POST | `/auth/logout` | refresh token | web: none · mobile: `{ refreshToken }` | 204 |
| GET | `/auth/me` | access token | — | 200 session |
| POST | `/auth/change-password` | access token | `{ currentPassword, newPassword }` | 204, signs out every device |

Session:

```json
{
  "accessToken": "…",
  "expiresIn": 900,
  "user": { "id": "…", "name": "…", "email": "…", "phone": null, "role": "OWNER",
            "isActive": true, "lastLoginAt": "…", "createdAt": "…", "updatedAt": "…" },
  "permissions": ["payments.record", "…"],
  "propertyScope": "ALL"
}
```

`propertyScope` is `"ALL"` for owner and admin, or an array of property ids for staff.

**Refresh tokens**

- `client: "web"` (default): the refresh token is set as cookie `rental_rt` — httpOnly,
  SameSite=Strict, scoped to `/api/v1/auth`. It never appears in a response body. The web
  app must send requests with credentials enabled.
- `client: "mobile"`: the refresh token is returned as `refreshToken` in the body and must
  be kept in the device keystore. Send it back in the body of refresh and logout.
- A refresh token works **once**; each refresh returns a new one. Presenting a used token
  revokes that whole login, so a client must never fire two refreshes in parallel.
- Passwords need at least 10 characters.

## Users — owner only (`users.manage`)

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/users` | — | Query: `page`, `pageSize`, `search`, `role`, `isActive` |
| POST | `/users` | `{ name, email, phone?, role: "OWNER" \| "ADMIN" \| "STAFF", password }` | 201. 409 `EMAIL_IN_USE` |
| GET | `/users/:id` | — | |
| PATCH | `/users/:id` | any of `{ name, phone, role, isActive }` | Changing role or status signs the user out |
| POST | `/users/:id/reset-password` | `{ newPassword }` | 204, signs the user out |
| PUT | `/users/:id/permissions` | `{ overrides: [{ permission, granted }] }` | Replaces the list; `[]` restores role defaults |
| PUT | `/users/:id/property-access` | `{ propertyIds: [] }` | Staff only; replaces the list |

User detail response:

```json
{ "user": { }, "permissions": ["…"], "overrides": [{ "permission": "reports.view", "granted": true }], "propertyIds": [] }
```

An existing Owner can create another Owner or promote an active Staff or Admin account
with `PATCH /users/:id` and `{ "role": "OWNER" }`. Reactivate inactive accounts first
(`OWNER_MUST_BE_ACTIVE`). Promotion requires a fresh sign-in. Each Owner has access
to every property and can grant the same access to others. These actions are audited.

Owner accounts are protected against demotion, deactivation, permission overrides and
password resets through Staff (`OWNER_PROTECTED`). Owners change their own passwords
in Settings. The permissions `users.manage`, `settings.manage` and `audit.view` cannot
be granted individually. Property access on a non-staff user returns `NOT_STAFF`.
Unknown or archived properties return `UNKNOWN_PROPERTY` with `details.missing`.

## Settings

| Method | Path | Permission | Body |
|---|---|---|---|
| GET | `/settings` | any signed-in user | — |
| PATCH | `/settings` | `settings.manage` | any of the fields below |

```json
{ "businessTimezone": "Asia/Kolkata", "currency": "INR", "defaultGraceDays": 0, "generationHorizonDays": 60 }
```

`currency` is one of the 18 codes in `packages/shared/src/currency.ts` (INR, USD, EUR, GBP, AED,
SAR, QAR, SGD, AUD, CAD, NZD, CHF, MYR, ZAR, NPR, LKR, PKR, BDT). It changes display only; amounts
are never converted. Messages and exports quote amounts in this currency.

## Audit log — owner only (`audit.view`)

| Method | Path | Query |
|---|---|---|
| GET | `/audit-logs` | `page`, `pageSize` (default 50), `entityType`, `entityId`, `actorId`, `action`, `from`, `to` (ISO timestamps) |

```json
{ "id": "…", "action": "user.permissions_changed", "entityType": "user", "entityId": "…",
  "actor": { "id": "…", "name": "…", "email": "…" }, "before": { }, "after": { },
  "ip": "…", "requestId": "…", "createdAt": "…" }
```

Every change to money, tenants, leases, rent, expenses, deposits, users and settings is
recorded (for example `payment.recorded`, `payment.reversed`, `rent.revised`,
`tenant.updated`, `expense.created`, `obligation.waived`, `lease.ended`), plus sign-ins
and failed sign-ins. Passwords and hashes are never stored in an audit entry.

## Properties and units

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/properties` | properties.view | `search`, `type`, `isActive`; each row has `unitCounts` |
| POST | `/properties` | properties.manage | `{ name, type, customType?, addressLine1, addressLine2?, city?, state?, postalCode?, description? }` |
| GET / PATCH | `/properties/:id` | view / manage | |
| DELETE | `/properties/:id` | properties.manage | Archives (soft). 409 `PROPERTY_HAS_ACTIVE_LEASES` |
| GET / POST | `/properties/:id/units` | view / manage | `{ name, unitNumber, defaultRent, status?: VACANT or UNAVAILABLE, description? }`. 409 `UNIT_NUMBER_IN_USE` |
| GET | `/units` | properties.view | `propertyId`, `status`, `search` |
| GET / PATCH / DELETE | `/units/:id` | view / manage | `OCCUPIED` is set by leases only |
| GET | `/units/:id/occupancy-history` | properties.view | Every tenancy, newest first |

## Tenants

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/tenants` | tenants.view | `search` (name, phone, email), `isActive`, `propertyId` |
| POST | `/tenants` | tenants.create | `{ fullName, phone, email?, address?, idType?, idNumber?, notes? }` |
| GET | `/tenants/:id` | tenants.view | Includes `leases` |
| PATCH | `/tenants/:id` | tenants.manage | Previous values kept in the audit log |

## Leases, schedules and rent revisions

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/leases` | leases.view | `tenantId`, `unitId`, `propertyId`, `status`, `search` |
| POST | `/leases/preview-schedule` | leases.view | Same terms as create plus `periods`; returns what would be billed |
| POST | `/leases` | leases.manage | `{ tenantId, unitId, startDate, endDate?, rentAmount, frequency, intervalUnit?, intervalCount?, firstDueDate, cycleAnchorDate?, graceDays?, depositAmount?, notes?, activate? }`. 409 `UNIT_OCCUPIED` |
| GET | `/leases/:id` | leases.view | Schedules, revisions and `balances` |
| PATCH | `/leases/:id` | leases.manage | `{ notes?, graceDays?, endDate? }`. Extending re-bills a cut-short period; may return `warnings` |
| DELETE | `/leases/:id` | leases.manage | Drafts only |
| POST | `/leases/:id/activate` | leases.manage | Draft to active; raises rent |
| POST | `/leases/:id/end` | leases.manage | `{ moveOutDate, reason?, prorateFinalPeriod? }`: cancels later rent, prorates the last period, returns `warnings` |
| POST | `/leases/:id/generate-obligations` | leases.manage | Idempotent; returns `{ created }` |
| POST | `/leases/:id/schedules` | rent.manage | `{ effectiveFrom, frequency, intervalUnit?, intervalCount?, firstDueDate, dryRun? }`. Must start on a billing-period boundary |
| POST | `/leases/:id/revisions` | rent.manage | `{ effectiveDate, amount, reason?, applyToExisting?, dryRun? }`. Never changes paid, part-paid or past-due rent |
| DELETE | `/leases/:id/revisions/:revisionId` | rent.manage | Only a future revision not yet billed |

## Rent obligations

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/obligations` | obligations.view | `status` (any of the nine), `view` (OPEN, OVERDUE, PAID), `tenantId`, `leaseId`, `propertyId`, `unitId`, `from`/`to` (due date), `search`, `sort` |
| GET | `/obligations/:id` | obligations.view | Includes every payment applied |
| POST | `/obligations/:id/waive`, `/cancel`, `/restore` | obligations.override | `{ reason }`. Cancel only while unpaid |

Each obligation carries `status`, `outstandingAmount`, `graceEndDate`, `isOverdue`,
`daysOverdue`, `settledOn`, `lateDays` and `lateDaysBeyondGrace`. Status is computed
from today in the business timezone.

## Payments

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/payments` | payments.view | `search` (tenant, reference, receipt no.), `method`, `status`, `from`/`to`, `tenantId`, `leaseId`, `propertyId` |
| POST | `/payments` | payments.record | **Requires an `Idempotency-Key` header.** `{ leaseId, amount, paymentDate, method, reference?, notes?, allocations?: [{ obligationId, amount }], autoAllocate?: DUE, ALL_OPEN or NONE, confirmDuplicate? }`. 201 new, 200 replay, 409 `POSSIBLE_DUPLICATE` |
| GET | `/payments/:id` | payments.view | Allocations, advance held, correction links |
| POST | `/payments/:id/reverse` | payments.reverse | `{ reason }` |
| POST | `/payments/:id/correct` | payments.reverse | Idempotency-Key plus `{ amount?, paymentDate?, method?, reference?, notes?, reason }`: reverses and records a linked replacement |
| POST | `/payments/:id/allocate` | payments.record | Applies held advance: `{ allocations }` |

## Ledger, adjustments and deposits

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/tenants/:id/ledger` | ledger.view | `from`, `to`, `leaseId`. Running balance; deposits listed separately |
| GET | `/tenants/:id/ledger/export` | ledger.view | `format=pdf` or `xlsx` |
| POST | `/tenants/:id/adjustments` | obligations.override | `{ type: OPENING_BALANCE, CHARGE or CREDIT, amount, adjustmentDate, reason, leaseId? }` |
| POST | `/adjustments/:id/void` | obligations.override | `{ reason }` |
| GET | `/leases/:id/deposit` | deposits.view | Received, deducted, refunded, balance, entries |
| POST | `/leases/:id/deposit/transactions` | deposits.manage | `{ type: RECEIVED, DEDUCTION or REFUND, amount, txnDate, method?, reference?, reason? }`. A deduction needs a reason; none may exceed the balance |
| POST | `/deposit-transactions/:id/void` | deposits.manage | `{ reason }` |

## Expenses

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET / POST | `/expense-categories` | expenses.view / expenses.manage | |
| PATCH | `/expense-categories/:id` | expenses.manage | `{ name?, isActive? }` |
| GET | `/expenses` | expenses.view | `propertyId`, `unitId`, `categoryId`, `scope`, `status`, `from`/`to`, `search` |
| POST | `/expenses` | expenses.record | `{ title, amount, categoryId, scope: PROPERTY, UNIT or GENERAL, propertyId?, unitId?, expenseDate, method, vendor?, description? }`. GENERAL is owner/admin only |
| GET / PATCH | `/expenses/:id` | view / expenses.manage | |
| POST | `/expenses/:id/void` | expenses.manage | `{ reason }` |

## Dashboard, analytics and reports

Filters: `preset` (today, this_week, this_month, last_month, this_year, custom),
`from`/`to` for custom, `propertyId`, `unitId`, `tenantId`.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/dashboard/summary` | reports.view | Portfolio counts; expected (by due date), collected (by payment date), outstanding, overdue, expenses, net cash flow, deposits held |
| GET | `/dashboard/charts` | reports.view | Monthly series, income by property, expenses by category, occupancy, status mix, tenant performance |
| GET | `/analytics/tenants` | analytics.view | `search`, `label`, `propertyId`, `sort` (score, -score, outstanding, name) |
| GET | `/analytics/tenants/:id` | analytics.view | Score, its three parts, counts, trend, labels |
| GET | `/reports/rent-roll` | reports.view | Active leases |
| GET | `/reports/property/:id` | reports.view | Per-unit figures for the period |
| GET | `/reports/export` | reports.view | `type` (rent-roll, payments, expenses, obligations, property, tenant-analytics), `format=pdf` or `xlsx` |

## Attachments

| Method | Path | Notes |
|---|---|---|
| POST | `/attachments` | multipart: `file`, `entityType` (lease, tenant, payment, expense), `entityId`, `kind`. PDF, JPEG, PNG or WebP up to 10 MB, checked by content |
| GET | `/attachments?entityType=&entityId=` | |
| GET | `/attachments/:id/download` | Always sent as a download |
| DELETE | `/attachments/:id` | Hides it; the file is kept |

Permission follows the record the file is attached to.

## Permissions

Defined in `packages/shared/src/permissions.ts`; the matrix is in
[PLAN.md](PLAN.md#6-user-role-and-permission-matrix).

`users.manage` · `settings.manage` · `audit.view` · `properties.view` · `properties.manage` ·
`tenants.view` · `tenants.create` · `tenants.manage` · `leases.view` · `leases.manage` ·
`rent.manage` · `obligations.view` · `obligations.override` · `payments.view` ·
`payments.record` · `payments.reverse` · `expenses.view` · `expenses.record` ·
`expenses.manage` · `deposits.view` · `deposits.manage` · `ledger.view` · `reports.view` ·
`analytics.view`


## Google Sheets mirror — owner only (`settings.manage`)

| Method | Path | Notes |
|---|---|---|
| GET | `/integrations/google-sheets` | Status: `available` (key installed), `serviceAccountEmail` to share the sheet with, `spreadsheetUrl`, `enabled`, `lastSyncedAt`, `lastError`, `rowCounts` |
| PUT | `/integrations/google-sheets` | `{ spreadsheet: link or ID, enabled }`. Opens the sheet first; 400 `SHEET_NOT_SHARED` / `SHEET_NOT_FOUND`, 409 `GOOGLE_NOT_CONFIGURED` |
| POST | `/integrations/google-sheets/sync` | Rewrites the app's nine tabs now. 409 `SYNC_IN_PROGRESS` |
| DELETE | `/integrations/google-sheets` | Stops updating; the sheet is not touched |

One-way: the app never reads the sheet. Values are written RAW (no formulas). Tenant ID numbers are never sent.

## Database backups — owner only (`settings.manage`)

| Method | Path | Notes |
|---|---|---|
| GET | `/backups` | Status: `enabled` (BACKUP_ENABLED), `storage` (`local` or `s3`), `keepDays`, `running`, `lastSuccessAt`, `lastError`, and `files` (newest first: `name`, `sizeBytes`, `createdAt`) |
| POST | `/backups` | Makes a backup now (201, returns the status). 409 `BACKUP_IN_PROGRESS`; 502 `BACKUP_FAILED` with pg_dump's reason; 500 `PG_DUMP_MISSING` |
| GET | `/backups/:name` | Downloads one file (`application/octet-stream`). Names other than `rental_YYYY-MM-DD_HHmmss.dump` → 400; unknown → 404 |

Backups are `pg_dump` custom-format files of the app's schema plus `btree_gist`, stored under `backups/` in the file store. With BACKUP_ENABLED the server makes one a day from 02:00 business time (retrying an hour after a failure) and removes ones older than BACKUP_KEEP_DAYS, always keeping the newest. Making and downloading a backup are recorded in the audit log (`backup.created`, `backup.downloaded`).

A download of an attachment whose file is gone from the store answers 410 `FILE_MISSING`.
