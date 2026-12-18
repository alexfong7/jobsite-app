# BuildTandem server image: API + built web app + operations tool (migrations, security check,
# backups, restore drill). Same image for the web service and the scheduled jobs.
# Ubuntu 24.04 because it ships the PostgreSQL 16 client tools that match the database.

ARG UBUNTU=ubuntu:24.04
ARG NODE_VERSION=22.24.0
ARG NODE_SHA256=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2

# ---------- build ----------
FROM ${UBUNTU} AS build
ARG NODE_VERSION
ARG NODE_SHA256
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*
# Node from nodejs.org, checked against its published SHA-256.
# Optional build secret "extra_ca": only for building behind a TLS-inspecting proxy. Not stored in the image.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export CURL_CA_BUNDLE=/run/secrets/extra_ca; fi; \
    curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && rm /tmp/node.tar.xz
ENV PATH=/opt/node/bin:$PATH
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export npm_config_cafile=/run/secrets/extra_ca; fi; \
    npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN npm run typecheck \
 && npm run build -w apps/web \
 && npm run bundle -w apps/api
# Only the native module the bundle leaves external, at the exact locked version.
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export npm_config_cafile=/run/secrets/extra_ca; fi; \
    mkdir -p /out && cd /out \
 && npm init -y >/dev/null \
 && npm install --no-audit --no-fund --omit=dev "@node-rs/argon2@$(node -p "require('/src/node_modules/@node-rs/argon2/package.json').version")"

# ---------- runtime ----------
FROM ${UBUNTU}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates postgresql-client-16 tini \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --home /app app
COPY --from=build /opt/node/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/web/dist ./web
ENV NODE_ENV=production \
    WEB_DIST_DIR=/app/web \
    HOST=0.0.0.0 \
    PORT=10000
USER app
EXPOSE 10000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
