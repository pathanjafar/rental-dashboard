# Rent Register — mobile app (Android and iOS)

Expo SDK 58, Expo Router, TypeScript. Uses the same API as the web app.

## Run on a phone or emulator

1. Start the database and API from the repository root (`pnpm db:up`, `pnpm dev:api`).
2. Tell the app where the API is. On a physical phone use your computer's LAN address:

   ```bash
   EXPO_PUBLIC_API_URL=http://192.168.1.20:4100/api/v1 pnpm start
   ```

   The Android emulator reaches the host at `10.0.2.2`, which is the default in `app.json`.
3. Scan the QR code with Expo Go (Android) or the Camera app (iOS).

## What it does

Sign in (refresh token kept in the device keystore) · overview with this month's
collection and overdue rent · quick payment entry with the amount pre-filled ·
rent due (still owed / overdue / paid) · tenants with ledger, payment behaviour and
PDF ledger sharing · payments · add expense · properties and units · payment behaviour.

Staff, settings, leases, rent changes and corrections are done in the web app.

## Checks

```bash
pnpm typecheck
```

```bash
npx expo-doctor
```

Builds for the stores: see `docs/DEPLOYMENT.md` in the repository root.
