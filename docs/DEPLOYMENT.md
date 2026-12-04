# Deployment

One small Linux server runs everything: PostgreSQL, the app (API + web on one
origin), Caddy for HTTPS, and a nightly backup job. The phone apps talk to the same
address.

## What you need

- A Linux server (2 GB RAM is plenty) with Docker and the Compose plugin.
- A domain or sub-domain (e.g. `rent.example.com`) whose DNS **A record points at the server**.
- Ports 80 and 443 open to the internet. Nothing else needs to be.

## First deployment

1. Copy the repository to the server.
2. Create the settings file and fill it in (each secret is a long random string):

   ```bash
   cp deploy/.env.prod.example deploy/.env.prod
   ```

3. Build and start:

   ```bash
   docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod up -d --build
   ```

   The app applies database migrations itself on every start. Caddy obtains the HTTPS
   certificate automatically on first request.

4. The owner account is created on the first start from `SEED_OWNER_NAME`,
   `SEED_OWNER_EMAIL` and `SEED_OWNER_PASSWORD` (check the log:
   `docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod logs app`).
   Then remove `SEED_OWNER_PASSWORD` from `deploy/.env.prod`; it is not needed again.
   The owner should sign in and change the password from **Settings**.

5. Open `https://<your domain>`, sign in as the owner, and add staff from **Staff**.

## Updating

```bash
git pull
```

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod up -d --build
```

Migrations run automatically. Hand-written migration SQL (CHECK constraints, the lease
overlap rule, the no-delete triggers) is in the same files and applies the same way.

## Backups and restore

The `backup` service writes a database dump and an archive of uploaded files to
`deploy/backups/` every 24 hours and keeps 30 days. **Copy that folder off the server**
(e.g. a nightly `rclone` to cloud storage); a backup on the same disk does not survive
the disk.

Restore a dump into an empty database:

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.prod exec -T db pg_restore -U rental -d rental --clean --if-exists < deploy/backups/rental_YYYY-MM-DD_HHMM.dump
```

Test a restore at least once before relying on it.

## Mobile apps

The mobile app is built with Expo's cloud build service (EAS), so no Mac is needed for
the iOS build.

1. Point the app at the server: in `apps/mobile/app.json` set `expo.extra.apiUrl` to
   `https://<your domain>/api/v1`.
2. From `apps/mobile`:

   ```bash
   npx eas-cli@latest build --platform android --profile production
   ```

   ```bash
   npx eas-cli@latest build --platform ios --profile production
   ```

   The first run asks you to sign in to an Expo account and creates the signing
   credentials. iOS needs an Apple Developer account.
3. For a private business app, Android builds can be installed directly from the `.apk`
   link EAS gives you; iOS builds go through TestFlight or Apple Business Manager.

## Security checklist

- [x] HTTPS everywhere (Caddy); `COOKIE_SECURE=true`; HSTS header sent by the app.
- [x] Database not exposed outside the Docker network.
- [x] Secrets only in `deploy/.env.prod` on the server; never in the repository or the web bundle.
- [x] Passwords hashed with argon2id; sign-in rate-limited per address.
- [x] Refresh tokens rotate, are stored hashed, and are revoked on reuse, password change, role change or deactivation.
- [x] Every API route checks permission on the server; staff are limited to assigned properties.
- [x] Uploaded files are type-checked by content, stored under generated names, and always downloaded (never rendered).
- [x] Spreadsheet exports neutralise formula injection.
- [x] Financial rows cannot be deleted (database triggers); the audit log cannot be edited.
- [ ] Off-server copy of backups — set this up.
- [ ] Rotate `JWT_ACCESS_SECRET` if it is ever exposed (everyone signs in again).

## Running checks locally

```bash
pnpm db:up
```

```bash
pnpm test
```

```bash
pnpm typecheck
```
