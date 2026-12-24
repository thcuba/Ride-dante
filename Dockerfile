FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=3000

# Dipendenze userspace Linux per discovery mDNS, PTPv2, PipeWire e ALSA
RUN apt-get update && apt-get install -y --no-install-recommends \
    avahi-utils \
    linuxptp \
    pipewire \
    wireplumber \
    alsa-utils \
    iproute2 \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build && mkdir -p /app/.data && chown -R node:node /app

USER node

EXPOSE 3000

CMD ["node", "server.ts"]
