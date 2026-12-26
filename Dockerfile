FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 BUILD_STANDALONE=1
ARG CACHE_SCOPE=local
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=mihomo-collector-${CACHE_SCOPE}-npm,target=/root/.npm \
    npm ci --prefer-offline --no-fund --no-audit
COPY . .
RUN --mount=type=cache,id=mihomo-collector-${CACHE_SCOPE}-next,target=/app/.next/cache,sharing=locked \
    npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
RUN install -d -m 0700 -o node -g node /data && ln -s /data /app/data
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
