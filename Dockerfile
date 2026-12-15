FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS frontend
WORKDIR /build/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM base AS backend
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci
COPY backend/ ./
RUN npm run prisma:generate && npm run build

FROM backend AS production
ENV NODE_ENV=production PORT=4000
COPY --from=frontend --chown=node:node /build/frontend/dist ./public
USER node
EXPOSE 4000
CMD ["sh", "-c", "npm run db:push && exec node dist/index.js"]
