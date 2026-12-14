FROM node:22.22.3-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund && rm -rf .next/cache

FROM node:22.22.3-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752 AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000
ARG VECTOR_BUILD_REVISION
LABEL org.opencontainers.image.revision=$VECTOR_BUILD_REVISION
ENV APP_REVISION=$VECTOR_BUILD_REVISION
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/tsconfig.json /app/next.config.ts ./
COPY --from=build /app/data ./data
COPY --from=build /app/prompts ./prompts
COPY --from=build /app/app ./app
COPY --from=build /app/lib ./lib
COPY --from=build /app/config ./config
COPY --from=build /app/tests/register-app-alias.mjs /app/tests/resolve-app-alias.mjs ./tests/
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/scripts ./scripts
USER node
EXPOSE 3000
CMD ["sh", "-ec", "node --experimental-strip-types scripts/ensure-embedding-index.mjs && exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0"]
