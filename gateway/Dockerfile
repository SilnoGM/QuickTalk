FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY gateway/package.json gateway/package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN npm ci

COPY gateway/tsconfig.json gateway/tsconfig.build.json gateway/drizzle.config.ts ./
COPY gateway/src ./src
COPY gateway/drizzle ./drizzle
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY gateway/package.json gateway/package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY gateway/drizzle ./drizzle

EXPOSE 8787
CMD ["node", "dist/server.js"]
