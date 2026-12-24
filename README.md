---
title: Snipply Backend
emoji: 🎬
colorFrom: red
colorTo: indigo
sdk: docker
app_port: 3001
pinned: false
---

# snipply-backend

AI video clipping backend for Snipply. Express + Supabase + ffmpeg.

Runs as a Docker container exposing port 3001. Health check: `GET /health`

## Captions & Whisper

- Transcription: Groq Whisper (`WHISPER_MODEL`, default `whisper-large-v3-turbo`)
  with word + segment timestamps. Requires `GROQ_API_KEY`. No local model hosting.
  Browser alternative (future, $0 server cost): run Whisper Tiny/Base/Small
  client-side with Transformers.js/WASM, as Clipmint does, and send word
  timestamps to the backend for burning.
- Caption styles: 9 real ASS styles burned by ffmpeg/libass — Hustle, Bounce,
  Highlighter, Neon, Deep Dive, Karaoke, Cinema, Marker, Clean.
  Send `settings.captionStyle` as the style name/key; list them via
  `GET /api/caption-styles`. Active-word highlighting is animated per word.
  Style definitions adapted from Clipmint (MIT, Copyright (c) 2026 Bennett
  Church / BencStudio, https://github.com/bennettc1213/clipmint-app).
  Install the named Google Fonts on the host for an exact match; otherwise
  libass falls back to an available sans font.
