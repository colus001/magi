# syntax=docker/dockerfile:1.7

FROM node:24.15.0-bookworm-slim AS workspace

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
WORKDIR /workspace
COPY . .

FROM workspace AS local-build
RUN pnpm --filter magi.chat --filter @magi/local... --filter @magi/web... install --frozen-lockfile
RUN pnpm build --filter=@magi/local... --filter=@magi/web... --concurrency=1
RUN pnpm --filter @magi/local deploy --prod --legacy /deploy/local

FROM node:24.15.0-bookworm-slim AS personal
ENV NODE_ENV=production MAGI_API_HOST=0.0.0.0 MAGI_API_PORT=4121
ENV MAGI_DATA_DIR=/var/lib/magi MAGI_WEB_ROOT=/app/web
WORKDIR /app/local
COPY --from=local-build --chown=node:node /deploy/local ./
COPY --from=local-build --chown=node:node /workspace/apps/web/dist /app/web
RUN install -d -m 0700 -o node -g node /var/lib/magi
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.MAGI_API_PORT}/api/health`).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js", "--serve-web"]

# Keep Cloud as the default Docker build for Disco and compose.cloud.yaml.
FROM workspace AS build
# Keep the root Turbo binary and only the dependency trees used by this image.
RUN pnpm --filter magi.chat --filter @magi/cloud... --filter @magi/web... install --frozen-lockfile
RUN pnpm build --filter=@magi/cloud... --filter=@magi/web... --concurrency=1
RUN pnpm --filter @magi/cloud deploy --prod --legacy /deploy/cloud

FROM node:24.15.0-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV MAGI_CLOUD_HOST=0.0.0.0
ENV MAGI_WEB_ROOT=/app/web
WORKDIR /app/cloud
COPY --from=build --chown=node:node /deploy/cloud ./
COPY --from=build --chown=node:node /workspace/apps/web/dist /app/web
RUN mkdir -p /var/lib/magi/attachments && chown -R node:node /var/lib/magi
USER node
EXPOSE 4124
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4124/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js", "--serve-web"]
