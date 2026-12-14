FROM node:22.22.3-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app ./app
COPY lib ./lib
COPY public ./public
COPY next.config.ts tsconfig.json next-env.d.ts ./
ARG BACKEND_INTERNAL_URL
ENV BACKEND_INTERNAL_URL=$BACKEND_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev --no-audit --no-fund && rm -rf .next/cache

FROM node:22.22.3-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752 AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001
ARG BACKEND_INTERNAL_URL
ARG VECTOR_BUILD_REVISION
LABEL org.opencontainers.image.revision=$VECTOR_BUILD_REVISION
ENV BACKEND_INTERNAL_URL=$BACKEND_INTERNAL_URL
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/public ./public
COPY --from=build /app/package.json /app/next.config.ts ./
COPY scripts/verify-frontend-config.mjs ./scripts/
USER node
EXPOSE 3001
CMD ["sh", "-ec", "node scripts/verify-frontend-config.mjs && exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0"]
