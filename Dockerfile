# Builds the homes database from data/homes.parquet, then a small image that only runs the server.
FROM debian:bookworm-slim AS data
ARG TARGETARCH=amd64
ARG DUCKDB=1.4.4
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gzip sqlite3 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL "https://github.com/duckdb/duckdb/releases/download/v${DUCKDB}/duckdb_cli-linux-${TARGETARCH}.gz" | gunzip > /usr/local/bin/duckdb && chmod +x /usr/local/bin/duckdb
WORKDIR /app/data
COPY data/homes.parquet data/sqlite.sh ./
RUN ./sqlite.sh

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=data /app/data/build/homes.sqlite data/build/homes.sqlite
COPY server.ts ./
COPY src src
COPY public public
RUN mkdir -p logs data/build/aerial && chown -R node:node logs data/build
USER node
EXPOSE 8080
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "server.ts"]
