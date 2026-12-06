# ServerForge PUBLIC DEMO image (claude-2). Build context = repo root:  docker build -f demo/Dockerfile .
# One container: ServerForge in SF_DEMO=1 mode + demo gateway + hourly reset. Only port 8080 is exposed.
# No SteamCMD, no game libraries, no volume: every byte of state is synthetic and regenerated at start and every hour.
FROM node:22-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY backend/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY backend/ ./
COPY --from=frontend /app/frontend/dist ./frontend/dist
COPY demo/gateway.mjs demo/demo-banner.js demo/run.mjs demo/api-allow.txt /demo/
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD node -e "require('http').get('http://127.0.0.1:8080/__demo/status',r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>process.exit(JSON.parse(b).state==='ready'?0:1))}).on('error',()=>process.exit(1))"
CMD ["node", "/demo/run.mjs"]
