# Google Sheets mirror

The app can copy its books into a Google Sheet: one tab each for Summary, Properties,
Units, Tenants, Leases, Rent due, Payments, Expenses and Deposits. It refreshes every
15 minutes and whenever the owner presses **Sync now** in Settings.

It is one-way. The app writes to the sheet and never reads it back, so the app stays the
record of truth and keeps its audit trail. Edits made in those tabs are overwritten at the
next sync; tabs you add yourself (charts, pivot tables) are left alone. Tenant ID numbers
are never copied.

Setting it up takes about ten minutes and is free.

## 1. Create a service account (once)

A service account is a Google "robot" login that the app uses to write to your sheet.

1. Open https://console.cloud.google.com and sign in with your Google account.
2. Create a project (top bar → project picker → **New project**), e.g. `rent-register`.
3. Turn on the Sheets API: **APIs & Services → Library**, search **Google Sheets API**, **Enable**.
4. **IAM & Admin → Service Accounts → Create service account**. Name it `rent-register-sheets`.
   Skip the optional role and user-access steps.
5. Open the new service account → **Keys → Add key → Create new key → JSON**. A `.json`
   file downloads.

Treat that file like a password: anyone who has it can write to every sheet shared with
the account.

## 2. Give the key to the app

1. Move the downloaded file somewhere **outside the project folder** (and outside OneDrive),
   for example `C:\secure\rent-register-sheets.json`.
2. Add one line to `apps/api/.env`:

   ```
   GOOGLE_SERVICE_ACCOUNT_KEY_FILE=C:/secure/rent-register-sheets.json
   ```

3. Restart the API.

On the production server, put the key at `deploy/secrets/google-sheets.json` (already
excluded from git) and set `GOOGLE_SERVICE_ACCOUNT_KEY_FILE=/run/secrets/google-sheets.json`
in `deploy/.env.prod`; the compose file mounts it read-only.

On Render, you can instead set `GOOGLE_SERVICE_ACCOUNT_JSON` in the service's
Environment tab to the private JSON for the account. The server reads only
`client_email` and `private_key`. A configured key file takes priority. Keep
the JSON out of Git, the web build and the database. Deploy after setting it.

## 3. Connect a sheet

1. Create an empty Google Sheet. Give each environment its own spreadsheet,
   even when the same service account can edit both.
2. In the app: **Settings → Google Sheets**. It shows the service account's address
   (ends in `iam.gserviceaccount.com`). Copy it.
3. In the sheet, **Share** → paste that address → role **Editor** → untick "Notify" → **Share**.
4. Paste the sheet's link into the app and press **Connect sheet**, then **Sync now**.

## If something goes wrong

| Message | Fix |
|---|---|
| "Google Sheets is not set up on the server yet" | The key path is missing or wrong in `.env`, or the API was not restarted |
| "The sheet is not shared with the app" | Share the sheet with the service account address as **Editor** |
| "Google refused the service account key" | The key was deleted in Google Cloud, or the Sheets API is not enabled for that project |
| "No Google Sheet was found" | The link is wrong, or the sheet was deleted |

The last error and the time of the last successful update are always shown in Settings.

## Stopping it

Press **Disconnect** in Settings. To cut access completely, also remove the service account
from the sheet's sharing, or delete its key in Google Cloud.
