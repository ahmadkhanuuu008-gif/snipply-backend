FROM node:24-slim

# FFmpeg (Debian build ships libx264/libass/freetype), Noto fonts for every
# supported caption language, Python + OpenCV + MediaPipe for followFace.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    fontconfig \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-noto-core \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    python3 \
    python3-opencv \
    libgles2 \
    libegl1 \
    libgl1 \
    libglib2.0-0 \
    python3-pip \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp (YouTube downloads) + MediaPipe (followFace face tracking).
# mediapipe is best-effort: if the wheel can't install, the pipeline falls
# back to centered reframing instead of failing the whole build.
RUN pip3 install --no-cache-dir --break-system-packages yt-dlp \
    && (pip3 install --no-cache-dir --break-system-packages mediapipe \
        || echo "WARN: mediapipe install failed — followFace will use center-crop fallback")

# followFace face-detection model (raw tflite loads directly through the
# MediaPipe Tasks API). Baked in so runtime never needs to download it.
RUN mkdir -p /usr/share/snipply && \
    curl -fsSL --retry 2 --max-time 60 \
      -o /usr/share/snipply/blaze_face_short_range.tflite \
      "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite" \
    || echo "WARN: face model download failed — followFace will use center-crop fallback"

# Caption display fonts: exact Samsaam template families from Google Fonts
# (all SIL OFL: Anton, Archivo Black, Barlow Condensed, Bebas Neue, Cause,
# Inter, Kanit, Lobster Two, Londrina Solid, Montserrat, Oswald, Playfair
# Display, Poppins) + TeX Gyre Heros OTF below (GUST Font License).
# Best-effort per URL: a missing family falls back to Noto/DejaVu, never fails.
RUN mkdir -p /usr/share/fonts/truetype/snipply && \
    cd /usr/share/fonts/truetype/snipply && i=0; \
    for u in \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/luckiestguy/LuckiestGuy-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/archivoblack/ArchivoBlack-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/poppins/Poppins-Bold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/bebasneue/BebasNeue-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/permanentmarker/PermanentMarker-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/figtree/Figtree%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/anton/Anton-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/oswald/Oswald%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/dancingscript/DancingScript%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/spacegrotesk/SpaceGrotesk%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/fredoka/Fredoka%5Bwdth%2Cwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/caveat/Caveat%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/roboto/Roboto%5Bwdth%2Cwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/cause/Cause%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-Bold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-ExtraBold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-BoldItalic.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/kanit/Kanit-ExtraBoldItalic.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowcondensed/BarlowCondensed-SemiBold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/barlowcondensed/BarlowCondensed-Bold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/lobstertwo/LobsterTwo-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/lobstertwo/LobsterTwo-Bold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/lobstertwo/LobsterTwo-BoldItalic.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/londrinasolid/LondrinaSolid-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/londrinasolid/LondrinaSolid-Black.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/archivo/Archivo%5Bwdth%2Cwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/baloo2/Baloo2%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/teko/Teko%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/playfairdisplay/PlayfairDisplay-Italic%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat-Italic%5Bwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/Inter-Italic%5Bopsz%2Cwght%5D.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/chelseamarket/ChelseaMarket-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/patrickhand/PatrickHand-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/rocksalt/RockSalt-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/gochihand/GochiHand-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/instrumentserif/InstrumentSerif-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/instrumentserif/InstrumentSerif-Italic.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/passionone/PassionOne-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/passionone/PassionOne-Bold.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/russoone/RussoOne-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/syncopate/Syncopate-Regular.ttf" \
      "https://raw.githubusercontent.com/google/fonts/main/ofl/syncopate/Syncopate-Bold.ttf" \
      ; do i=$((i+1)); curl -fsSL --retry 2 -o "style-${i}.ttf" "$u" || { echo "font skip: $u"; rm -f "style-${i}.ttf"; }; done && \
    for f in texgyreheros-regular texgyreheros-bold texgyreheros-italic texgyreheros-bolditalic; do \
      curl -fsSL --retry 2 -o "$f.otf" "https://mirrors.ctan.org/fonts/tex-gyre/opentype/$f.otf" \
        || { echo "font skip: $f"; rm -f "$f.otf"; }; done && \
    fc-cache -f

WORKDIR /app

COPY package*.json ./
RUN npm install --production

# Cache bust: 2026-12-26-v2 (Groq-first AI chain, 93/93 tests, Noto fonts, MediaPipe)
COPY . .

# Hugging Face Spaces runs the container as UID/GID 1000 — own the app dir
RUN chown -R 1000:1000 /app

# Temporary video processing writes to /tmp (os.tmpdir()), which is world-writable;
# videoWorker.js creates snipply-<uuid> dirs there and rmSync-cleans them after each job.

EXPOSE 7860

CMD ["node", "src/index.js"]
