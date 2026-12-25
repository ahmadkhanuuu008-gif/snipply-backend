// Upload validation: magic-byte sniffing + extension/MIME allowlists + size
// caps for every asset kind the product accepts. Nothing reaches storage
// (or the renderer) unless it passes here — declared content-type alone is
// never trusted.

const MB = 1024 * 1024;

// Kind → limits. `types` are canonical extensions we accept after sniffing.
const KINDS = {
  video: {
    max: 400 * MB,
    ext: ['mp4', 'mov', 'm4v', 'webm', 'mkv'],
    mime: ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska'],
  },
  logo: {
    max: 2 * MB,
    ext: ['png', 'jpg', 'jpeg', 'webp'],
    mime: ['image/png', 'image/jpeg', 'image/webp'],
  },
  music: {
    max: 50 * MB,
    ext: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
    mime: ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/flac'],
  },
  endcard_image: {
    max: 10 * MB,
    ext: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
    mime: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  },
  endcard_video: {
    max: 100 * MB,
    ext: ['mp4', 'mov', 'webm'],
    mime: ['video/mp4', 'video/quicktime', 'video/webm'],
  },
};

// ── Magic bytes ──────────────────────────────────────────────────────────────
function sniff(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // ISO-BMFF: ....ftypXXXX (mp4 / mov / m4a)
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12).toLowerCase();
    if (['m4a ', 'm4b ', 'mp4a'].includes(brand)) return { ext: 'm4a', mime: 'audio/mp4' };
    if (['qt  '].includes(brand)) return { ext: 'mov', mime: 'video/quicktime' };
    return { ext: 'mp4', mime: 'video/mp4' };
  }
  // Matroska / WebM
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return { ext: 'webm', mime: 'video/webm' };
  }
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  // PNG
  if (buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') return { ext: 'png', mime: 'image/png' };
  // GIF
  if (buffer.toString('ascii', 0, 3) === 'GIF') return { ext: 'gif', mime: 'image/gif' };
  // WEBP (RIFF....WEBP)
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  // WAV (RIFF....WAVE)
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') {
    return { ext: 'wav', mime: 'audio/wav' };
  }
  // OGG
  if (buffer.toString('ascii', 0, 4) === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' };
  // FLAC
  if (buffer.toString('ascii', 0, 4) === 'fLaC') return { ext: 'flac', mime: 'audio/flac' };
  // MP3: ID3 tag or raw frame sync
  if (buffer.toString('ascii', 0, 3) === 'ID3') return { ext: 'mp3', mime: 'audio/mpeg' };
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0) return { ext: 'mp3', mime: 'audio/mpeg' };
  // AAC (ADTS)
  if (buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) return { ext: 'aac', mime: 'audio/aac' };

  return null;
}

function extOf(filename = '') {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(filename));
  return m ? m[1].toLowerCase() : '';
}

/**
 * Validate a binary asset upload.
 * @returns {{ok:true, contentType:string, ext:string} | {ok:false, error:string}}
 */
function validateAsset(kind, buffer, { filename = '', contentType = '' } = {}) {
  const spec = KINDS[kind];
  if (!spec) return { ok: false, error: `Unknown asset kind "${kind}"` };
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Empty upload' };
  }
  if (buffer.length > spec.max) {
    return { ok: false, error: `File too large (max ${Math.round(spec.max / MB)}MB for ${kind})` };
  }

  const sniffed = sniff(buffer);
  if (!sniffed) {
    return { ok: false, error: `Unrecognized or corrupted ${kind} file — use one of: ${spec.ext.join(', ')}` };
  }
  if (!spec.ext.includes(sniffed.ext)) {
    return { ok: false, error: `File type .${sniffed.ext} is not allowed for ${kind} — use: ${spec.ext.join(', ')}` };
  }

  // Declared type/extension must not contradict the actual bytes
  const declaredExt = extOf(filename);
  if (declaredExt && declaredExt !== sniffed.ext &&
      !(declaredExt === 'jpeg' && sniffed.ext === 'jpg') &&
      !(declaredExt === 'jpg' && sniffed.ext === 'jpeg') &&
      !(declaredExt === 'm4v' && sniffed.ext === 'mp4')) {
    return { ok: false, error: `File extension .${declaredExt} does not match its actual content (.${sniffed.ext})` };
  }
  if (contentType && spec.mime.length) {
    const ct = contentType.split(';')[0].trim().toLowerCase();
    // declared type must be from the kind's family (image/*, audio/*, video/*)
    const family = ct.split('/')[0];
    const kindFamily = spec.ext[0] === 'png' || spec.ext[0] === 'jpg' || spec.ext[0] === 'gif' || spec.ext[0] === 'webp'
      ? 'image' : kind === 'music' ? 'audio' : 'video';
    if (family !== kindFamily && !spec.mime.includes(ct)) {
      return { ok: false, error: `Content-Type "${ct}" does not match a valid ${kind} type` };
    }
  }

  return { ok: true, contentType: sniffed.mime, ext: sniffed.ext };
}

/**
 * Pre-upload metadata check for the direct-to-storage (presigned) video flow.
 * Bytes can't be inspected here — the worker re-sniffs after download.
 */
function validateVideoMeta({ filename = '', contentType = '', fileSize = 0 } = {}) {
  const spec = KINDS.video;
  if (!Number.isFinite(Number(fileSize)) || Number(fileSize) <= 0) {
    return { ok: false, error: 'fileSize is required' };
  }
  if (Number(fileSize) > spec.max) {
    return { ok: false, error: 'File too large. Free uploads up to 400MB — use a YouTube link for longer videos.' };
  }
  const ext = extOf(filename);
  if (ext && !spec.ext.includes(ext)) {
    return { ok: false, error: `Unsupported video format .${ext} — use: ${spec.ext.join(', ')}` };
  }
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (ct && !ct.startsWith('video/') && !spec.mime.includes(ct)) {
    return { ok: false, error: `Content-Type "${ct}" is not a video type` };
  }
  return { ok: true };
}

/** Sniff a downloaded video file on disk before processing (worker-side). */
function validateVideoFile(filePath) {
  const fs = require('fs');
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64);
    const n = fs.readSync(fd, buf, 0, 64, 0);
    const head = buf.subarray(0, n);
    const s = sniff(head);
    if (!s) return { ok: false, error: 'Downloaded file is not a valid video (unrecognized format)' };
    const isVideo = ['mp4', 'mov', 'webm'].includes(s.ext) || s.mime.startsWith('video/');
    if (!isVideo) return { ok: false, error: `Downloaded file is a ${s.ext} file, not a video` };
    return { ok: true, ext: s.ext };
  } catch (err) {
    return { ok: false, error: `Could not read uploaded file: ${err.message}` };
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

module.exports = { KINDS, sniff, validateAsset, validateVideoMeta, validateVideoFile };
