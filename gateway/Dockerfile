FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY gateway/package.json gateway/package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN npm ci

COPY gateway/tsconfig.json gateway/tsconfig.build.json gateway/drizzle.config.ts ./
COPY gateway/src ./src
COPY gateway/drizzle ./drizzle
RUN npm run build

FROM node:24-bookworm-slim AS admin-build
WORKDIR /app/admin
COPY admin/package.json admin/package-lock.json ./
RUN npm ci
COPY admin/ ./
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV ADMIN_DIST_PATH=/app/public/admin

COPY gateway/package.json gateway/package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ffmpeg && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=admin-build /app/admin/dist ./public/admin
COPY gateway/drizzle ./drizzle

EXPOSE 8787
CMD ["node", "dist/server.js"]
