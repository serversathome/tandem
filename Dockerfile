FROM node:22-alpine AS web
WORKDIR /build/web
COPY web/package*.json ./
RUN npm install --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:22-alpine
LABEL org.opencontainers.image.title="Tandem" \
      org.opencontainers.image.description="One friendly web interface for Proxmox VE and TrueNAS" \
      org.opencontainers.image.source="https://github.com/serversathome/tandem" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production PORT=8080
WORKDIR /app/server
COPY server/package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server/ ./
COPY --from=web /build/web/dist /app/web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health >/dev/null || exit 1
CMD ["node", "index.js"]
