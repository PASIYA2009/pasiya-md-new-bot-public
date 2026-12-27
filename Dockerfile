FROM node:22-bookworm-slim

# ffmpeg  -> sticker / convert / voice notes
# python3 -> yt-dlp (song / video downloads)
# git     -> Baileys 7 installs libsignal from GitHub
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=300 --max-semi-space-size=4" \
    MALLOC_ARENA_MAX=2

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

COPY . .
EXPOSE 3000 26809
CMD ["node", "index.js"]
