# Multi-stage production build for Krikbuzz Live (single host serves API, WS, and built React SPA)
FROM node:20-alpine AS builder
WORKDIR /app

# Copy package manifests first for better layer caching
COPY package.json tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install

# Copy source code
COPY shared ./shared
COPY server ./server
COPY client ./client

# Build shared -> server -> client
RUN npm run build

# Production runtime image
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install --omit=dev

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 5000
CMD ["node", "server/dist/index.js"]
