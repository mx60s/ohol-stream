# syntax=docker/dockerfile:1
#
# Agents service image (Node 24 + tsx).
# Build context MUST be the repo root:
#   docker build -f agents/Dockerfile .
#
# The app reads ../data/game-data.json.gz relative to the agents dir
# (/app/data/game-data.json.gz here), serves HTTP on $PORT (default 8787)
# and writes logs to $LOG_DIR (default ./logs).

FROM node:24-slim

WORKDIR /app/agents

# Dependencies first for layer caching. tsx + typescript are runtime
# deps (npm start -> tsx src/main.ts), so install everything.
COPY agents/package.json agents/package-lock.json ./
RUN npm ci

COPY agents/ ./

# Game data lives at repo-root data/, i.e. /app/data in the image.
COPY data/ /app/data/

# Default LOG_DIR target (app may also create it itself).
RUN mkdir -p /app/agents/logs

EXPOSE 8787

CMD ["npm", "start"]
