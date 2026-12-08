# syntax=docker/dockerfile:1

# ---------- Etapa de build ----------
FROM node:24-alpine AS build

RUN echo "os-refresh 2026-12-08" && apk upgrade --no-cache && apk add --no-cache libc6-compat

WORKDIR /app

ENV CI=1 \
    HUSKY=0 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --no-frozen-lockfile

COPY . .
RUN pnpm run build

# ---------- Etapa de ejecución ----------
FROM node:24-alpine AS runtime

RUN echo "os-refresh 2026-12-08" && apk upgrade --no-cache

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/server.mjs ./server.mjs

USER node

EXPOSE 3000

CMD ["node", "server.mjs"]
