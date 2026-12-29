// Snipply caption styles — clean-room recreation of common short-form
// caption looks (45 styles) + Lime Pop + the original 9 Snipply styles (keys kept
// working for backward compatibility). Rendered as ASS/libass traits by
// src/services/captions.js. No third-party caption code or assets used.
// Fonts fall back gracefully if not installed (see Dockerfile font note).

const CAPTION_FONTS = [
  'Anton','Archivo','Archivo Black','Arial','Asap','Asap Condensed','Assistant',
  'Barlow','Barlow Condensed','Bebas Neue','Bricolage Grotesque','Cabin','Cairo',
  'Chivo','Chivo Mono','Comfortaa','Cormorant Garamond','DM Sans','DM Serif Display',
  'Dancing Script','EB Garamond','Figtree','Fredoka','Fugaz One','Gabarito','Geist',
  'Geist Mono','Gelasio','Gloria Hallelujah','Gochi Hand','Great Vibes','Heebo',
  'IBM Plex Mono','Inter','Instrument Serif','Italiana','Jost','Kalam','Karla','Lato',
  'Libre Baskerville','Libre Franklin','Lora','Manrope','Merriweather','Montserrat',
  'Montserrat Alternates','M PLUS Rounded 1c','Mukta','Mulish','Nanum Brush Script',
  'Noto Sans JP','Noto Sans KR','Noto Sans SC','Noto Serif','Nunito','Open Sans',
  'Oswald','Outfit','Pacifico','Playfair Display','Poppins','PT Serif','Quicksand',
  'Raleway','Roboto','Roboto Condensed','Roboto Mono','Roboto Slab','Rubik',
  'Sacramento','Sansita Swashed','Source Serif 4','Space Grotesk','Spartan',
  'Urbanist','Work Sans','Yanone Kaffeesatz',
]; // 78 fonts

const CAPTION_ANIMATIONS = [
  { key: 'none', name: 'None' }, { key: 'bounce', name: 'Bounce' },
  { key: 'underline', name: 'Underline' }, { key: 'box', name: 'Box' },
  { key: 'pop', name: 'Pop' }, { key: 'scale', name: 'Scale' },
  { key: 'slide-left', name: 'Slide left' }, { key: 'slide-up', name: 'Slide up' },
  { key: 'seamless-bounce', name: 'Seamless bounce' },
  { key: 'highlighter-box', name: 'Highlighter box around' },
  { key: 'blur-switch', name: 'Blur switch' },
  { key: 'baby-earthquake', name: 'Baby earthquake' },
  { key: 'glitch-zoom', name: 'Glitch infinite zoom' },
  { key: 'focus', name: 'Focus' }, { key: 'blur-in', name: 'Blur in' },
  { key: 'backdrop', name: 'With backdrop' },
  { key: 'soft-landing', name: 'Soft landing' },
  { key: 'baby-steps', name: 'Baby steps' }, { key: 'grow', name: 'Grow' },
  { key: 'breathe', name: 'Breathe' },
]; // 20 animations

// Trait schema (all optional except name/font/per):
// font, bold, italic, per(words/line), upper, lower, scale, stroke(0-1 rel),
// shadow, spacing, text, outline, hi(active colour), hi2(number colour),
// entry(default animation key), activeScale, activeColor, box, boxText,
// pill, backdrop, chip, bar, dim, wipe, reveal, glow, underline, strike,
// tilt, effect(special renderer: typewriter|decode|glitch|shuffle|gradient|
// dot|stack|focus|negative|retro3d|elastic|handheld|comic|keyword)
const S = (name, font, o = {}) => ({ name, font, bold: true, per: 3, entry: 'pop', hi: '#ffd600', hi2: '#2bff88', ...o });

const CAPTION_STYLES = {
  // ── Original 9 (DO NOT rename keys — existing clips/settings use them) ──
  hustle:    S('Hustle', 'Montserrat', { upper: true, stroke: 0.20, shadow: 0.06, activeColor: true, activeScale: 0.10 }),
  bounce:    S('Bounce', 'Anton', { bold: false, per: 2, upper: true, stroke: 0.24, shadow: 0.09, activeColor: true, activeScale: 0.16, scale: 1.12, tilt: true, hi: '#ffe600', hi2: '#39ff6a' }),
  highlight: S('Highlighter', 'Archivo Black', { bold: false, upper: true, stroke: 0.13, box: true, boxText: '#000000', activeScale: 0.06, hi: '#a6ff00', hi2: '#ff6a3d' }),
  neon:      S('Neon', 'Poppins', { glow: true, entry: 'blur-in', shadow: 0.03, activeColor: true, activeScale: 0.06, hi: '#00e5ff', hi2: '#ff3df0' }),
  deepdive:  S('Deep Dive', 'Poppins', { per: 6, lower: true, dim: true, activeColor: true, entry: 'slide-up', scale: 0.86, hi: '#6ef3ff', hi2: '#ffd23f' }),
  cinema:    S('Cinema', 'Bebas Neue', { bold: false, upper: true, reveal: true, spacing: 0.04, entry: 'none', scale: 1.35, hi: '#ffcc33', hi2: '#ff5a36' }),
  marker:    S('Marker', 'Kalam', { bold: false, stroke: 0.14, underline: true, activeScale: 0.08, hi: '#ffe14d', hi2: '#ff4d6d' }),
  clean:     S('Clean', 'Figtree', { per: 7, pill: true, entry: 'blur-in', activeColor: true, scale: 0.78, hi: '#ffe14d', hi2: '#7dffb2' }),

  // ── 45 short-form styles (karaoke below is shared with the original 9) ──
  wordcut:        S('Word Cut', 'Inter', { per: 2, upper: true, stroke: 0.22, shadow: 0.07, entry: 'none', activeColor: false }),
  markersweep:    S('Marker Sweep', 'Archivo Black', { bold: false, upper: true, box: true, boxText: '#ffffff', hi: '#a855f7', hi2: '#ec4899', entry: 'box' }),
  negativekeywords: S('Negative Keywords', 'Archivo', { upper: true, effect: 'keyword', text: '#ffffff', hi: '#000000', outline: '#ffffff', entry: 'pop' }),
  karaoke:        S('Karaoke', 'Montserrat', { per: 5, wipe: true, stroke: 0.16, entry: 'blur-in', scale: 0.90, hi: '#19e08a', hi2: '#ffd23f' }),
  handwritten:    S('Handwritten', 'Caveat', { bold: false, per: 3, entry: 'slide-up', scale: 1.15, hi: '#ffd23f' }),
  mozi:           S('Mozi', 'Poppins', { per: 3, activeColor: true, hi: '#22c55e', stroke: 0.18 }),
  simple:         S('Simple', 'Oswald', { bold: false, per: 4, upper: true, stroke: 0.10, entry: 'blur-in', scale: 1.05, spacing: 0.03 }),
  softbuild:      S('Soft Build', 'Dancing Script', { bold: false, per: 3, entry: 'blur-in', scale: 1.2, reveal: true, hi: '#f9a8d4' }),
  typewriter:     S('Typewriter', 'Roboto Mono', { per: 4, effect: 'typewriter', entry: 'none', scale: 0.9, hi: '#ffffff' }),
  glide:          S('Glide', 'Manrope', { per: 3, entry: 'slide-left', activeColor: true, hi: '#38bdf8' }),
  doodle:         S('Doodle', 'Gloria Hallelujah', { bold: false, per: 3, tilt: true, entry: 'bounce', hi: '#facc15' }),
  editorial:      S('Editorial', 'Playfair Display', { per: 4, effect: 'keyword', hi: '#d4af37', entry: 'blur-in', scale: 0.95 }),
  softcut:        S('Soft Cut', 'DM Sans', { per: 3, entry: 'blur-switch', activeColor: true, hi: '#a5b4fc' }),
  beasty:         S('Beasty', 'Archivo Black', { bold: false, italic: true, per: 3, upper: true, stroke: 0.28, shadow: 0.08, scale: 1.18, activeColor: true, activeScale: 0.12, hi: '#22ff66', hi2: '#ffe600' }),
  thinkmedia:     S('Think Media', 'Inter', { per: 5, pill: true, entry: 'blur-in', scale: 0.85, activeColor: true, hi: '#facc15' }),
  popline:        S('Popline', 'Montserrat', { per: 3, upper: true, underline: true, hi: '#a855f7', stroke: 0.18 }),
  deepdiver:      S('Deep Diver', 'Inter', { per: 4, bar: true, text: '#000000', hi: '#000000', entry: 'slide-up', scale: 0.9 }),
  youshaei:       S('Youshaei', 'Montserrat', { per: 3, upper: true, stroke: 0.2, activeColor: true, activeScale: 0.08, hi: '#22c55e' }),
  podp:           S('Pod P', 'Poppins', { per: 5, entry: 'blur-in', scale: 0.88, activeColor: true, hi: '#fde047' }),
  punch:          S('Punch', 'Anton', { bold: false, per: 2, upper: true, stroke: 0.26, entry: 'pop', activeScale: 0.22, scale: 1.15, hi: '#ff3b30' }),
  retro3d:        S('Retro 3D', 'Archivo Black', { bold: false, per: 3, upper: true, effect: 'retro3d', hi: '#ff6ec7', hi2: '#00e5ff' }),
  bouncingdot:    S('Bouncing Dot', 'Poppins', { per: 4, effect: 'dot', entry: 'bounce', hi: '#facc15' }),
  breathe:        S('Breathe', 'Nunito', { per: 3, entry: 'breathe', activeColor: true, hi: '#7dd3fc' }),
  crossline:      S('Crossline', 'Archivo', { per: 3, upper: true, strike: true, hi: '#ef4444', entry: 'slide-left' }),
  focus:          S('Focus', 'Inter', { per: 4, effect: 'focus', entry: 'focus', hi: '#ffffff' }),
  withbackdrop:   S('With Backdrop', 'Montserrat', { per: 4, backdrop: true, entry: 'backdrop', activeColor: true, hi: '#facc15' }),
  elastic:        S('Elastic', 'Fredoka', { per: 3, effect: 'elastic', entry: 'scale', hi: '#fb7185' }),
  handheld:       S('Handheld', 'Archivo', { per: 3, effect: 'handheld', entry: 'baby-earthquake', hi: '#facc15' }),
  stackcut:       S('Stack Cut', 'Anton', { bold: false, per: 3, upper: true, effect: 'stack', entry: 'pop', scale: 1.1 }),
  negativetext:   S('Negative Text', 'Archivo', { per: 3, upper: true, effect: 'negative', text: '#ffffff', hi: '#ffffff', entry: 'blur-in' }),
  chipbackground: S('Chip Background', 'Montserrat', { per: 3, chip: true, text: '#000000', hi: '#ffffff', hi2: '#facc15', entry: 'box' }),
  glitchinfinite: S('Glitch Infinite', 'Space Grotesk', { per: 3, effect: 'glitch', entry: 'glitch-zoom', hi: '#ff003c', hi2: '#ffe600' }),
  highlighterbox: S('Highlighter Box', 'Archivo', { per: 3, entry: 'highlighter-box', box: true, boxText: '#000000', hi: '#fde047' }),
  babyearthquake: S('Baby Earthquake', 'Archivo Black', { bold: false, per: 3, upper: true, entry: 'baby-earthquake', effect: 'handheld', hi: '#facc15' }),
  grow:           S('Grow', 'Montserrat', { per: 3, entry: 'grow', activeColor: true, activeScale: 0.35, hi: '#4ade80' }),
  seamlessbounce: S('Seamless Bounce', 'Poppins', { per: 3, entry: 'seamless-bounce', activeColor: true, hi: '#f472b6' }),
  softlanding:    S('Soft Landing', 'Manrope', { per: 3, entry: 'soft-landing', activeColor: true, hi: '#93c5fd' }),
  blurswitch:     S('Blur Switch', 'Inter', { per: 3, entry: 'blur-switch', activeColor: true, hi: '#c084fc' }),
  sticker:        S('Sticker', 'Fredoka', { per: 3, stroke: 0.45, outline: '#ffffff', text: '#111111', entry: 'pop', tilt: true, hi: '#111111' }),
  fontshuffle:    S('Font Shuffle', 'Instrument Serif', { italic: true, per: 3, effect: 'shuffle', entry: 'pop', hi: '#facc15' }),
  decode:         S('Decode', 'IBM Plex Mono', { per: 3, effect: 'decode', text: '#22ff66', hi: '#22ff66', entry: 'none' }),
  comic:          S('Comic', 'Fredoka', { per: 3, effect: 'comic', backdrop: true, text: '#111111', hi: '#f97316', entry: 'pop' }),
  blurin:         S('Blur In', 'Inter', { per: 3, entry: 'blur-in', activeColor: true, hi: '#e2e8f0' }),
  babysteps:      S('Baby Steps', 'Quicksand', { per: 3, entry: 'baby-steps', text: '#ffffff', outline: '#ec4899', stroke: 0.3, hi: '#ec4899' }),
  sunset:         S('Sunset', 'Archivo Black', { bold: false, per: 3, upper: true, effect: 'gradient', hi: '#ec4899', hi2: '#ffffff', entry: 'pop' }),

  // ── Lime Pop: white mixed-case words, lime-green keywords popping larger,
  //    black outline/shadow, energetic word-by-word pop (clean-room) ──
  limepop:        S('Lime Pop', 'Fredoka', { per: 3, effect: 'keyword', keywordScale: 0.18, text: '#ffffff', outline: '#000000', stroke: 0.30, shadow: 0.10, scale: 1.12, activeScale: 0.18, entry: 'pop', hi: '#b6ff2e', hi2: '#b6ff2e' }),
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Resolve a user/frontend style name ("Word Cut", "word-cut", "beasty"…)
// to a template, or null for legacy/custom settings.
function resolveCaptionStyle(name) {
  if (!name) return null;
  const key = norm(name);
  for (const [k, t] of Object.entries(CAPTION_STYLES)) {
    if (k === key || norm(t.name) === key) return { key: k, ...t };
  }
  return null;
}

function listCaptionStyles() {
  return Object.entries(CAPTION_STYLES).map(([key, t]) => ({
    key, name: t.name, font: t.font, wordsPerLine: t.per,
    highlight: t.hi, highlight2: t.hi2, uppercase: !!t.upper,
    animation: t.entry || 'pop',
  }));
}

function listCaptionFonts() { return [...CAPTION_FONTS]; }
function listCaptionAnimations() { return CAPTION_ANIMATIONS.map((a) => ({ ...a })); }

// Merge per-style customize params over a template.
// customize: { font, weight:'normal'|'bold'|number, textColor,
//              case:'as-typed'|'uppercase'|'lowercase', animation }
function applyCustomize(tpl, customize = {}) {
  if (!tpl) return tpl;
  const t = { ...tpl };
  if (customize.font && CAPTION_FONTS.includes(customize.font)) t.font = customize.font;
  if (customize.weight != null) {
    t.bold = customize.weight === 'bold' || Number(customize.weight) >= 600;
  }
  if (customize.textColor) t.text = customize.textColor;
  if (customize.case === 'uppercase') { t.upper = true; t.lower = false; }
  if (customize.case === 'lowercase') { t.lower = true; t.upper = false; }
  if (customize.case === 'as-typed' || customize.case === 'asTyped') { t.upper = false; t.lower = false; }
  if (customize.animation && CAPTION_ANIMATIONS.some((a) => a.key === customize.animation)) {
    t.entry = customize.animation;
  }
  if (customize.italic != null) t.italic = !!customize.italic;
  if (customize.underline != null) t.underline = !!customize.underline;
  return t;
}

module.exports = {
  CAPTION_STYLES, CAPTION_FONTS, CAPTION_ANIMATIONS,
  resolveCaptionStyle, listCaptionStyles, listCaptionFonts,
  listCaptionAnimations, applyCustomize,
};
