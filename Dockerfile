# ---- 1) Bağımlılıkları kur (git sadece bu aşamada lazım) ----
FROM node:22-bookworm-slim AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN git config --global url."https://github.com/".insteadOf ssh://git@github.com/ \
 && npm ci --omit=dev

# ---- 2) Çalışan imaj: node + ffmpeg + yt-dlp + rembg (!kes için) ----
FROM node:22-bookworm-slim
ARG TARGETARCH
ENV CUTOUT_PYTHON=/opt/cutout-venv/bin/python \
    CUTOUT_MODEL=u2net_human_seg \
    U2NET_HOME=/opt/rembg-models \
    NUMBA_CACHE_DIR=/opt/numba-cache \
    OMP_NUM_THREADS=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && case "$TARGETARCH" in arm64) f=yt-dlp_linux_aarch64 ;; *) f=yt-dlp_linux ;; esac \
 && curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$f" \
 && chmod +x /usr/local/bin/yt-dlp
WORKDIR /app
# Arka plan silme aracı + modeli imaja göm (bot çalışırken internetten indirmesin)
COPY requirements-cutout.txt src/cutout.py ./cutout-setup/
RUN python3 -m venv /opt/cutout-venv \
 && /opt/cutout-venv/bin/pip install --no-cache-dir -r cutout-setup/requirements-cutout.txt \
 && /opt/cutout-venv/bin/python cutout-setup/cutout.py --download-only "$CUTOUT_MODEL" \
 # İlk kesmede ~1 dk süren derlemeyi (numba) şimdi yap: deneme fotoğrafıyla bir kez çalıştır
 && /opt/cutout-venv/bin/python -c "from PIL import Image, ImageDraw; im = Image.new('RGB', (400, 400), 'white'); ImageDraw.Draw(im).ellipse((120, 60, 280, 380), fill='brown'); im.save('/tmp/warm.png')" \
 && (/opt/cutout-venv/bin/python cutout-setup/cutout.py /tmp/warm.png /tmp/warm-out.png "$CUTOUT_MODEL" || true) \
 && rm -f /tmp/warm.png /tmp/warm-out.png \
 && chmod -R a+rX "$U2NET_HOME" && chmod -R a+rwX "$NUMBA_CACHE_DIR" \
 && rm -rf cutout-setup
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
RUN mkdir -p auth_info && chown node:node auth_info
USER node
ENV NODE_ENV=production
CMD ["node", "src/index.js"]
