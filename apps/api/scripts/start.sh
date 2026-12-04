#!/bin/sh
# Container start: apply migrations, create the first owner account if asked to,
# then run the app. Used by the Dockerfile (Render and the VM stack alike).
set -e

node node_modules/prisma/build/index.js migrate deploy

# Only while SEED_OWNER_EMAIL is set. The seed adds what is missing and changes
# nothing that exists, so repeating it on every start is harmless.
if [ -n "$SEED_OWNER_EMAIL" ]; then
  node dist/seed.js
fi

exec node --enable-source-maps dist/server.js
