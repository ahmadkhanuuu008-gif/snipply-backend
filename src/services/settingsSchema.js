// Clip Settings schema: validation + normalization + defaults.
// Every setting the product exposes is validated here, server-side, before a
// job is queued — so the worker can trust `settings` and the output matches
// what the user chose. Unknown keys are preserved (forward compatible) but
// never trusted for rendering unless they pass validation below.

const ASPECT_RATIOS = ['9:16', '4:5', '3:4', '1:1', '4:3', '16:9'];
const CLIP_LENGTHS = ['auto', '30', '60', '90'];
const CLIP_COUNTS = ['auto', '3', '5', '10']; // '3' kept for the existing UI
const EXPORT_SIZES = ['1080', '720', '480', '360'];
const CAPTION_BACKGROUNDS = ['none', 'box', 'word'];
const CAPTION_EFFECTS = ['none', 'pop', 'letter_pop', 'glow', 'fade_in', 'fade_out', 'flicker', 'glitter'];
const LOOKS = [
  'original', 'teal_orange', 'warm_film', 'golden_hour', 'cool_night',
  'clean_pop', 'black_white', 'vintage_film', 'soft_matte', 'vivid',
];

// The 13 kept caption styles (8 Claude banger + 5 hover) (must match captionBanger.js).
// Old saved style names fall back to the first style, never error.
const CAPTION_STYLES = [
  'Risk Taker', 'IShowSpeed', 'Real Shamani', 'Green Pop', 'Simple', 'Duo', 'Tokyo', 'Word by Word',
  'Word Cut', 'Marker Sweep', 'Negative keywords', 'Karaoke', 'Mozi',
];

// Languages exposed in the UI. `spoken` feeds Whisper (ISO-639-1),
// `written` is the caption translation target (Gemini).
const LANGUAGES = [
  { code: 'auto', name: 'Auto detect' },
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'nl', name: 'Dutch' },
  { code: 'ru', name: 'Russian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'pl', name: 'Polish' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ar', name: 'Arabic' },
  { code: 'he', name: 'Hebrew' },
  { code: 'hi', name: 'Hindi' },
  { code: 'bn', name: 'Bengali' },
  { code: 'ur', name: 'Urdu' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'te', name: 'Telugu' },
  { code: 'kn', name: 'Kannada' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'mr', name: 'Marathi' },
  { code: 'ne', name: 'Nepali' },
  { code: 'si', name: 'Sinhala' },
  { code: 'th', name: 'Thai' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ms', name: 'Malay' },
  { code: 'fil', name: 'Filipino' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese (Simplified)' },
  { code: 'zh-TW', name: 'Chinese (Traditional)' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'fi', name: 'Finnish' },
  { code: 'cs', name: 'Czech' },
  { code: 'el', name: 'Greek' },
  { code: 'ro', name: 'Romanian' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'bg', name: 'Bulgarian' },
  { code: 'sr', name: 'Serbian' },
  { code: 'hr', name: 'Croatian' },
  { code: 'sk', name: 'Slovak' },
  { code: 'ca', name: 'Catalan' },
  { code: 'fa', name: 'Persian' },
  { code: 'sw', name: 'Swahili' },
  { code: 'am', name: 'Amharic' },
];

const SPOKEN_LANGUAGE_CODES = new Set(LANGUAGES.map((l) => l.code));
// Written (translation) targets: everything except "auto detect", plus
// Hinglish (Hindi/Urdu speech in Roman letters, e.g. "aap kaise ho") —
// a written form only, never a Whisper spoken-language code.
const WRITTEN_LANGUAGE_CODES = new Set([...LANGUAGES.filter((l) => l.code !== 'auto').map((l) => l.code), 'hinglish']);

const clampInt = (v, min, max, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
};

const asBool = (v, dflt) => (v === undefined || v === null ? dflt : Boolean(v));

const HEX = /^#?[0-9a-fA-F]{6}$/;
const normHex = (v, dflt) => {
  if (typeof v !== 'string' || !HEX.test(v.trim())) return dflt;
  const s = v.trim();
  return (s.startsWith('#') ? s : `#${s}`).toLowerCase();
};

const enumOf = (v, allowed, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const s = String(v);
  return allowed.includes(s) ? s : dflt;
};

const langOf = (v, allowed, dflt) => {
  if (v === undefined || v === null || v === '') return dflt;
  const s = String(v);
  return allowed.has(s) ? s : dflt;
};

// Upload refs ride in settings as { type, fileKey, url?, name? } — validate the
// shape so a tampered client can't smuggle arbitrary paths into the renderer.
function normalizeAsset(v, kinds) {
  if (!v || typeof v !== 'object') return null;
  const type = String(v.type || '');
  if (!kinds.includes(type)) return null;
  const fileKey = typeof v.fileKey === 'string' ? v.fileKey : '';
  if (!fileKey || fileKey.length > 400) return null;
  return {
    type,
    fileKey,
    name: typeof v.name === 'string' ? v.name.slice(0, 160) : '',
    contentType: typeof v.contentType === 'string' ? v.contentType.slice(0, 100) : '',
    duration: Number.isFinite(Number(v.duration)) ? Number(v.duration) : undefined,
  };
}

/**
 * Validate + normalize a Clip Settings payload.
 * @returns {{ok: true, settings: object} | {ok: false, errors: string[]}}
 */
function validateSettings(input) {
  const errors = [];
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  // ── Layout ────────────────────────────────────────────────────────────────
  const aspectRatio = enumOf(s.aspectRatio, ASPECT_RATIOS, '9:16');
  if (s.aspectRatio !== undefined && s.aspectRatio !== null && s.aspectRatio !== '' && !ASPECT_RATIOS.includes(String(s.aspectRatio))) {
    errors.push(`aspectRatio must be one of: ${ASPECT_RATIOS.join(', ')}`);
  }
  const exportSizeRaw = String(s.exportSize ?? '').trim().toLowerCase().replace(/p$/i, '');
  const exportSize = exportSizeRaw === 'auto' ? 'auto' : enumOf(exportSizeRaw, EXPORT_SIZES, '1080');
  if (s.exportSize !== undefined && s.exportSize !== null && s.exportSize !== '' &&
      !EXPORT_SIZES.includes(String(s.exportSize).replace(/p$/i, '')) &&
      String(s.exportSize) !== 'auto') {
    errors.push(`exportSize must be one of: ${EXPORT_SIZES.join(', ')} (or auto)`);
  }
  const followFace = true; // MediaPipe automatic in clipping, no user toggle

  // ── Selection ─────────────────────────────────────────────────────────────
  // Standard lengths keep target ranges; any other numeric length (10-180s,
  // e.g. 45) is an exact length honored by selection + worker.
  const clipLengthRaw = String(s.clipLength ?? '').trim().replace(/s$/i, '');
  const clipLengthOk = !clipLengthRaw || CLIP_LENGTHS.includes(clipLengthRaw)
    || (/^\d+$/.test(clipLengthRaw) && Number(clipLengthRaw) >= 10 && Number(clipLengthRaw) <= 180);
  const clipLength = clipLengthOk && clipLengthRaw ? clipLengthRaw : 'auto';
  if (!clipLengthOk) errors.push(`clipLength must be one of: ${CLIP_LENGTHS.join(', ')} or an exact length in seconds (10-180)`);
  const clipLengthMode = s.clipLengthMode === 'exact' ? 'exact' : 'auto';
  const lengthRange = s.lengthRange && Number.isFinite(Number(s.lengthRange.min)) && Number.isFinite(Number(s.lengthRange.max))
    ? { min: Math.max(5, Math.min(180, Number(s.lengthRange.min))), max: Math.max(5, Math.min(300, Number(s.lengthRange.max))) } : null;
  const clipCountRaw = String(s.clipCount ?? '').trim();
  const clipCountOk = !clipCountRaw || clipCountRaw === 'auto'
    || (/^\d+$/.test(clipCountRaw) && Number(clipCountRaw) >= 1 && Number(clipCountRaw) <= 10);
  const clipCount = clipCountOk && clipCountRaw ? clipCountRaw : 'auto';
  if (!clipCountOk) errors.push('clipCount must be auto or a number from 1 to 10');

  // ── Languages ────────────────────────────────────────────────────────────
  const spokenLanguage = langOf(s.spokenLanguage, SPOKEN_LANGUAGE_CODES, 'auto');
  if (s.spokenLanguage && !SPOKEN_LANGUAGE_CODES.has(String(s.spokenLanguage))) {
    errors.push(`spokenLanguage "${s.spokenLanguage}" is not a supported language`);
  }
  const writtenLanguage = s.writtenLanguage && s.writtenLanguage !== 'auto'
    ? langOf(s.writtenLanguage, WRITTEN_LANGUAGE_CODES, null)
    : null;
  if (s.writtenLanguage && s.writtenLanguage !== 'auto' && !WRITTEN_LANGUAGE_CODES.has(String(s.writtenLanguage))) {
    errors.push(`writtenLanguage "${s.writtenLanguage}" is not a supported language`);
  }

  // ── Signature (branding) ──────────────────────────────────────────────────
  let signature = null;
  if (s.signature && typeof s.signature === 'object') {
    const mode = enumOf(s.signature.mode, ['none', 'text', 'logo'], 'none');
    if (s.signature.mode && !['none', 'text', 'logo'].includes(String(s.signature.mode))) {
      errors.push('signature.mode must be none, text or logo');
    }
    if (mode === 'text') {
      const text = String(s.signature.text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);
      if (!text) errors.push('signature.text is required when signature.mode is "text"');
      signature = { mode: 'text', text };
    } else if (mode === 'logo') {
      const asset = normalizeAsset(s.signature.logo, ['logo']);
      if (!asset) errors.push('signature.logo must be a valid uploaded logo asset');
      else signature = { mode: 'logo', logo: asset };
    } else {
      signature = { mode: 'none' };
    }
  } else if (typeof s.signature === 'string') {
    // Convenience: "none" | "@handle" | plain text
    const text = s.signature.trim();
    signature = !text || text === 'none'
      ? { mode: 'none' }
      : { mode: 'text', text: text.replace(/[\r\n]+/g, ' ').slice(0, 80) };
  } else {
    signature = { mode: 'none' };
  }

  // ── Music / audio ─────────────────────────────────────────────────────────
  const muteVideo = asBool(s.muteVideo, false);
  let music = null;
  const musicEnabled = asBool(s.musicEnabled, false);
  if (musicEnabled) {
    const asset = normalizeAsset(s.music, ['music']);
    if (!asset) {
      // Legacy UI sends musicGenre only — treat as "no file" (no crash).
      if (s.music && typeof s.music === 'object') errors.push('music must be a valid uploaded audio file');
    } else {
      music = { asset, volume: clampInt(s.musicVolume ?? s.volume, 0, 100, 30) };
    }
  }

  // ── Captions ──────────────────────────────────────────────────────────────
  const captionsEnabled = asBool(s.captionsEnabled, true);
  let captionStyle = s.captionStyle;
  if (captionStyle !== undefined && captionStyle !== null && captionStyle !== '') {
    const clean = String(captionStyle).replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60);
    captionStyle = clean ? require('./captionStyles').resolveCaptionStyle(clean).name : CAPTION_STYLES[0]; // 48+13 catalogue; unknown -> Risk Taker
  } else {
    captionStyle = CAPTION_STYLES[0];
  }

  const captionBackground = enumOf(s.captionBackground, CAPTION_BACKGROUNDS, null);
  if (s.captionBackground && !CAPTION_BACKGROUNDS.includes(String(s.captionBackground))) {
    errors.push(`captionBackground must be one of: ${CAPTION_BACKGROUNDS.join(', ')}`);
  }
  const captionEffect = enumOf(s.captionEffect, CAPTION_EFFECTS, 'none');
  if (s.captionEffect && !CAPTION_EFFECTS.includes(String(s.captionEffect))) {
    errors.push(`captionEffect must be one of: ${CAPTION_EFFECTS.join(', ')}`);
  }

  const captionX = s.captionX === undefined || s.captionX === null || s.captionX === ''
    ? null
    : (() => {
        const n = Number(s.captionX);
        if (!Number.isFinite(n) || n < 0 || n > 1) { errors.push('captionX must be between 0 and 1'); return null; }
        return n;
      })();
  const captionY = s.captionY === undefined || s.captionY === null || s.captionY === ''
    ? null
    : (() => {
        const n = Number(s.captionY);
        if (!Number.isFinite(n) || n < 0 || n > 1) { errors.push('captionY must be between 0 and 1'); return null; }
        return n;
      })();

  // ── Look / color grade ────────────────────────────────────────────────────
  const look = enumOf(s.look, LOOKS, 'original');
  if (s.look && !LOOKS.includes(String(s.look))) {
    errors.push(`look must be one of: ${LOOKS.join(', ')}`);
  }
  const lookStrength = clampInt(s.lookStrength, 0, 100, 50);
  const sharpen = clampInt(s.sharpen, 0, 100, 0);
  const vintage = clampInt(s.vintage, 0, 100, 0);
  const filmGrain = clampInt(s.filmGrain, 0, 100, 0);
  const glow = clampInt(s.glow, 0, 100, 0);
  const vignette = clampInt(s.vignette, 0, 100, 0);

  // ── End card ──────────────────────────────────────────────────────────────
  let endCard = null;
  if (s.endCard && typeof s.endCard === 'object') {
    const asset = normalizeAsset(s.endCard, ['endcard_image', 'endcard_video']);
    if (!asset) errors.push('endCard must be a valid uploaded image or video');
    else endCard = asset;
  } else if (typeof s.endCard === 'string' && s.endCard && s.endCard !== 'none') {
    errors.push('endCard must be a valid uploaded image or video');
  }

  // ── Brand kit ─────────────────────────────────────────────────────────────
  const saveBrandKit = asBool(s.saveBrandKit, false);

  const settings = {
    workflow: ['captions', 'auto-edit'].includes(s.workflow) ? s.workflow : 'clips',
    // Library-clip source (POST /videos/from-clip): preserved so the worker
    // never deletes the reused source clip file after processing.
    sourceClipId: typeof s.sourceClipId === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(s.sourceClipId) ? s.sourceClipId : null,
    // Per-clip metadata stored live-compatibly when clips columns are absent.
    clipMetadata: sanitizeClipMetadata(s.clipMetadata),
    // Browser Whisper (primary, unlimited) word timestamps; null = Groq fallback.
    browserTranscript: require('./browserTranscript').sanitizeBrowserTranscript(s.browserTranscript),
    autoEditStyle: typeof s.autoEditStyle === 'string' ? s.autoEditStyle.slice(0, 60) : '',
    motionGraphics: s.motionGraphics === undefined || s.motionGraphics === null ? true : asBool(s.motionGraphics, true),
    musicFileKey: typeof s.musicFileKey === 'string' && /^music\/[A-Za-z0-9/_.-]{1,300}$/.test(s.musicFileKey) ? s.musicFileKey : '',
    // layout
    aspectRatio, exportSize: exportSize === 'auto' ? 'auto' : exportSize, followFace,
    // selection
    clipLength, clipLengthMode, lengthRange, clipCount,
    // languages
    spokenLanguage, writtenLanguage,
    // signature / music / end card
    signature, music, muteVideo, endCard,
    // captions
    captionsEnabled, captionStyle,
    captionSize: clampInt(s.captionSize, captionsEnabled ? 14 : 10, 40, 20),
    captionOpacity: clampInt(s.captionOpacity, captionsEnabled ? 60 : 0, 100, 100),
    captionShadow: s.captionShadow === undefined || s.captionShadow === null || s.captionShadow === ''
      ? null : clampInt(s.captionShadow, 0, 100, null),
    captionLines: s.captionLines === undefined || s.captionLines === null || s.captionLines === '' || Number(s.captionLines) === 0
      ? null : clampInt(s.captionLines, 1, 3, null),
    captionStroke: s.captionStroke === undefined || s.captionStroke === null || s.captionStroke === ''
      ? null : clampInt(s.captionStroke, 0, 100, null),
    captionItalic: s.captionItalic === undefined || s.captionItalic === null ? null : asBool(s.captionItalic, false),
    captionUnderline: s.captionUnderline === undefined || s.captionUnderline === null ? null : asBool(s.captionUnderline, false),
    captionPosition: (() => {
      const pos = s.captionPosition && typeof s.captionPosition === 'object' ? s.captionPosition : null;
      const x = pos ? Number(pos.x) : captionX; const y = pos ? Number(pos.y) : captionY;
      return Number.isFinite(x) && Number.isFinite(y)
        ? { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) } : null;
    })(),
    captionX, captionY,
    captionBackground,
    captionEffect,
    textColor: normHex(s.textColor, null), // null = exact style colour (no override)
    highlightColor: normHex(s.highlightColor, null),
    font: sanitizeFont(s.font),
    primaryFont: sanitizeFont(s.primaryFont),
    secondaryFont: sanitizeFont(s.secondaryFont),
    captionWordSpacing: clampInt(s.captionWordSpacing, 0, 40, 0),
    captionLineSpacing: clampInt(s.captionLineSpacing, 60, 160, 100),
    fontWeight: typeof s.fontWeight === 'string' ? s.fontWeight.slice(0, 20) : '',
    captionCase: ['asTyped', 'uppercase', 'lowercase'].includes(s.captionCase) ? s.captionCase : '',
    animation: typeof s.animation === 'string' ? s.animation.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 40) : '',
    autoHookEnabled: asBool(s.autoHookEnabled, false),
    autoHookType: s.autoHookType === 'headline' ? 'headline' : 'viral',
    autoHookText: typeof s.autoHookText === 'string' ? s.autoHookText.slice(0, 120) : '',
    showHookOnly: asBool(s.showHookOnly, false),
    captionLanguage: typeof s.captionLanguage === 'string' ? s.captionLanguage.slice(0, 40) : '',
    // look
    look, lookStrength, sharpen, vintage, filmGrain, glow, vignette,
    // brand kit
    saveBrandKit,
    // passthrough (used by moment-finding / project management)
    contentFocus: typeof s.contentFocus === 'string' ? s.contentFocus.slice(0, 500) : '',
    projectName: typeof s.projectName === 'string' ? s.projectName.slice(0, 160) : '',
    // legacy fields the existing UI still sends — kept so old clients work
    musicEnabled, musicGenre: typeof s.musicGenre === 'string' ? s.musicGenre.slice(0, 40) : '',
    highlight2Color: normHex(s.highlight2Color, null),
  };

  return errors.length ? { ok: false, errors } : { ok: true, settings };
}

// Older builds shipped free-form style names ("Rainbow Word", "Bold Yellow"…)
// that map to the legacy colour fallback — accepted, not an error.
function isLegacyStyleName(name) {
  return /^[A-Za-z][A-Za-z0-9 _-]{1,30}$/.test(name);
}

function sanitizeFont(v) {
  if (typeof v !== 'string') return '';
  // Font family names feed ffmpeg drawtext/libass — keep it boring.
  return v.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60);
}

// clipMetadata: { [clipId or index]: {title,score,description,hashtags,tags} }
// Capped + sanitized so settings jsonb cannot grow unbounded via the client.
function sanitizeClipMetadata(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const { sanitizeMetadata } = require('./clipMetadata');
  const out = {};
  for (const [key, value] of Object.entries(v).slice(0, 50)) {
    if (!/^[A-Za-z0-9-]{1,80}$/.test(key)) continue;
    const meta = sanitizeMetadata(value || {});
    if (Object.keys(meta).length) out[key] = meta;
  }
  return out;
}

// Defaults used when a client sends nothing (also used by brand-kit apply).
function defaultSettings() {
  return validateSettings({}).settings;
}

module.exports = {
  validateSettings,
  defaultSettings,
  ASPECT_RATIOS,
  CLIP_LENGTHS,
  CLIP_COUNTS,
  EXPORT_SIZES,
  CAPTION_BACKGROUNDS,
  CAPTION_EFFECTS,
  CAPTION_STYLES,
  LOOKS,
  LANGUAGES,
  SPOKEN_LANGUAGE_CODES,
  WRITTEN_LANGUAGE_CODES,
};
