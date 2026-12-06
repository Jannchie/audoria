FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential python3 \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY api/package.json api/package.json
COPY web/package.json web/package.json
COPY packages/lyrics-core/package.json packages/lyrics-core/package.json
COPY packages/score-core/package.json packages/score-core/package.json
COPY packages/lyrics-editor/package.json packages/lyrics-editor/package.json
COPY apps/lyrics-editor/package.json apps/lyrics-editor/package.json
COPY apps/vocal-probe/package.json apps/vocal-probe/package.json
COPY apps/desktop/package.json apps/desktop/package.json

RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm -C packages/lyrics-core build
RUN pnpm -C packages/score-core build
RUN pnpm -C web build
RUN pnpm -C api build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app

ARG TARGETARCH
# curl stays installed: deployments health-check the container with it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
  && case "$TARGETARCH" in \
       amd64) ytdlp_asset=yt-dlp_linux ;; \
       arm64) ytdlp_asset=yt-dlp_linux_aarch64 ;; \
       *) echo "unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
     esac \
  && curl -L "https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytdlp_asset}" -o /usr/local/bin/yt-dlp \
  && chmod +x /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

ENV YTDLP_PATH=/usr/local/bin/yt-dlp

RUN corepack enable

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/api/node_modules ./api/node_modules
COPY --from=builder /app/api/dist ./api/dist
COPY --from=builder /app/web/dist ./web/dist
COPY --from=builder /app/api/package.json ./api/package.json
COPY --from=builder /app/packages/lyrics-core/dist ./packages/lyrics-core/dist
COPY --from=builder /app/packages/lyrics-core/node_modules ./packages/lyrics-core/node_modules
COPY --from=builder /app/packages/lyrics-core/package.json ./packages/lyrics-core/package.json
COPY --from=builder /app/packages/score-core/dist ./packages/score-core/dist
COPY --from=builder /app/packages/score-core/node_modules ./packages/score-core/node_modules
COPY --from=builder /app/packages/score-core/package.json ./packages/score-core/package.json
COPY --from=builder /app/web/package.json ./web/package.json
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x ./docker-entrypoint.sh \
  && mkdir -p /app/api/data

EXPOSE 8787

ENTRYPOINT ["./docker-entrypoint.sh"]
