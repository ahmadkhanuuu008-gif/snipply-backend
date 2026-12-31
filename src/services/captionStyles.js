// Snipply caption styles — clean-room recreation of common short-form
// caption looks (45 styles) + Lime Pop + the original 9 Snipply styles (keys kept
// working for backward compatibility). Rendered as ASS/libass traits by
// src/services/captions.js. No third-party caption code or assets used.
// Fonts fall back gracefully if not installed (see Dockerfile font note).

const { BANGER_NAMES, listBangerStyles, resolveBangerStyle, resolveAnyBangerStyle, BANGER_TEMPLATES } = require('./captionBanger');

const CAPTION_FONTS = [
  'Anton','Archivo','Archivo Black','Arial','Asap','Asap Condensed','Assistant',
  'Barlow','Barlow Condensed','Bebas Neue','Bricolage Grotesque','Cabin','Cairo',
  'Chivo','Chivo Mono','Comfortaa','Cormorant Garamond','DM Sans','DM Serif Display',
  'Dancing Script','EB Garamond','Figtree','Fredoka','Fugaz One','Gabarito','Geist',
  'Geist Mono','Gelasio','Gloria Hallelujah','Gochi Hand','Great Vibes','Heebo',
  'IBM Plex Mono','Inter','Inter ExtraBold','Instrument Serif','Italiana','Jost','Kalam','Karla','Lato',
  'Libre Baskerville','Libre Franklin','Lora','Manrope','Merriweather','Montserrat',
  'Montserrat Alternates','M PLUS Rounded 1c','Mukta','Mulish','Nanum Brush Script',
  'Noto Sans JP','Noto Sans KR','Noto Sans SC','Noto Serif','Nunito','Open Sans',
  'Oswald','Outfit','Pacifico','Playfair Display','Poppins','PT Serif','Quicksand',
  'Raleway','Roboto','Roboto Condensed','Roboto Mono','Roboto Slab','Rubik',
  'Sacramento','Sansita Swashed','Source Serif 4','Space Grotesk','Spartan',
  'Urbanist','Work Sans','Yanone Kaffeesatz',
  'Plus Jakarta Sans','Baloo 2','Kanit','Allura','Kaushan Script','Lexend','League Spartan','Teko','Bangers','Luckiest Guy','Lilita One','Titan One','Patua One','Bungee','Abril Fatface','Permanent Marker','Caveat','Lobster Two','Londrina Solid','Noto Nastaliq Urdu','Noto Sans Devanagari',
  // Exact Samsaam template fonts (2026-12-30): TeX Gyre Heros (GUST Font
  // License, CTAN OTF in Dockerfile), Cause Black = Cause 900 (SIL OFL,
  // Google Fonts). Paid/personal Samsaam fonts are NOT used: TacticSans ->
  // TeX Gyre Heros/Inter, DrukCond -> Barlow Condensed/Bebas Neue,
  // New Note -> Lobster Two, Network -> Poppins/Kanit (closest legal).
  'TeX Gyre Heros','Cause','Cause Black',
  // Banger caption families (Google Fonts, SIL OFL)
  'Chelsea Market','Patrick Hand','Rock Salt','Gochi Hand','Passion One','Russo One','Syncopate',
]; // 103 fonts

// Caption animations: the 56 watched in Samsaam's editor 2026-12-30, in
// panel order (Letter animations 6, main list 35, New animations 15).
// Clean-room recreation of the visible motion; see captions.js entryTag.
// Ahmad asked to remove every previous Snipply animation — old saved
// selections fall back to Pop in applyCustomize instead of breaking.
const CAPTION_ANIMATIONS = [
  // Letter animations
  { key: 'letters-rise-up', name: 'Letters Rise Up', group: 'Letter animations' },
  { key: 'letters-drop-in', name: 'Letters Drop In', group: 'Letter animations' },
  { key: 'letters-spring', name: 'Letters Spring', group: 'Letter animations' },
  { key: 'letters-flip-up', name: 'Letters Flip Up', group: 'Letter animations' },
  { key: 'letters-glide-in', name: 'Letters Glide In', group: 'Letter animations' },
  { key: 'letters-rise-strong', name: 'Letters Rise Strong', group: 'Letter animations' },
  // Animations
  { key: 'none', name: 'None', group: 'Animations' },
  { key: 'appear', name: 'Appear', group: 'Animations' },
  { key: 'word-by-word', name: 'Word by Word', group: 'Animations' },
  { key: 'pop', name: 'Pop', group: 'Animations' },
  { key: 'settle-up', name: 'Settle Up', group: 'Animations' },
  { key: 'bouncy-reveal', name: 'Bouncy Reveal', group: 'Animations' },
  { key: 'bounce-left', name: 'Bounce Left', group: 'Animations' },
  { key: 'bounce-right', name: 'Bounce Right', group: 'Animations' },
  { key: 'bounce-down', name: 'Bounce Down', group: 'Animations' },
  { key: 'bounce', name: 'Bounce', group: 'Animations' },
  { key: 'rise', name: 'Rise', group: 'Animations' },
  { key: 'slide-up', name: 'Slide Up', group: 'Animations' },
  { key: 'slide-down', name: 'Slide Down', group: 'Animations' },
  { key: 'slide-in-right', name: 'Slide In Right', group: 'Animations' },
  { key: 'slide-up-words', name: 'Slide Up Words', group: 'Animations' },
  { key: 'settle-down', name: 'Settle Down', group: 'Animations' },
  { key: 'drift-glide', name: 'Drift Glide', group: 'Animations' },
  { key: 'sweep-rise', name: 'Sweep Rise', group: 'Animations' },
  { key: 'launch-up', name: 'Launch Up', group: 'Animations' },
  { key: 'scale-up', name: 'Scale Up', group: 'Animations' },
  { key: 'scale-down', name: 'Scale Down', group: 'Animations' },
  { key: 'construct-pop', name: 'Construct Pop', group: 'Animations' },
  { key: 'blur-fade', name: 'Blur Fade', group: 'Animations' },
  { key: 'blur-in', name: 'Blur In', group: 'Animations' },
  { key: 'blur-reveal-words', name: 'Blur Reveal Words', group: 'Animations' },
  { key: 'blur-reveal-random', name: 'Blur Reveal Random', group: 'Animations' },
  { key: 'blur-unfold', name: 'Blur Unfold', group: 'Animations' },
  { key: 'blur-lift', name: 'Blur Lift', group: 'Animations' },
  { key: 'motion-blur-swing', name: 'Motion Blur Swing', group: 'Animations' },
  { key: 'focus-settle', name: 'Focus Settle', group: 'Animations' },
  { key: 'word-rise-blur', name: 'Word Rise Blur', group: 'Animations' },
  { key: 'letter-rush', name: 'Letter Rush', group: 'Animations' },
  { key: 'letter-rush-pop', name: 'Letter Rush Pop', group: 'Animations' },
  { key: 'letter-glide', name: 'Letter Glide', group: 'Animations' },
  { key: 'letter-rise', name: 'Letter Rise', group: 'Animations' },
  { key: 'flicker-in', name: 'Flicker In', group: 'Animations' },
  // New animations
  { key: 'fade-in', name: 'Fade In', group: 'New animations' },
  { key: 'drop-in', name: 'Drop In', group: 'New animations' },
  { key: 'slide-up-new', name: 'Slide Up (New)', group: 'New animations' },
  { key: 'fade-and-scale', name: 'Fade and Scale', group: 'New animations' },
  { key: 'bounce-in', name: 'Bounce In', group: 'New animations' },
  { key: 'elastic', name: 'Elastic', group: 'New animations' },
  { key: 'highlight', name: 'Highlight', group: 'New animations' },
  { key: 'blur-and-sharpen', name: 'Blur and Sharpen', group: 'New animations' },
  { key: 'wave', name: 'Wave', group: 'New animations' },
  { key: 'slide-in-from-left', name: 'Slide In From Left', group: 'New animations' },
  { key: 'color-transition', name: 'Color Transition', group: 'New animations' },
  { key: 'pulsing-dot', name: 'Pulsing Dot', group: 'New animations' },
  { key: 'typewriter-wipe', name: 'Typewriter Wipe', group: 'New animations' },
  { key: 'slide-left-by-character', name: 'Slide Left by Character', group: 'New animations' },
  { key: 'slide-up-by-word', name: 'Slide Up by Word', group: 'New animations' },
]; // 56 animations

// Trait schema (all optional except name/font/per):
// font, bold, italic, per(words/line), upper, lower, scale, stroke(0-1 rel),
// shadow, spacing, text, outline, hi(active colour), hi2(number colour),
// entry(default animation key), activeScale, activeColor, box, boxText,
// pill, backdrop, chip, bar, dim, wipe, reveal, glow, underline, strike,
// tilt, effect(special renderer: typewriter|decode|glitch|shuffle|gradient|
// dot|stack|focus|negative|retro3d|elastic|handheld|comic|keyword)
// Ahmad 2026-12-31: only 8 Claude banger styles remain (see
// captionBanger.js). Old saved style names fall back to the first kept
// style (Risk Taker) instead of breaking.
const CAPTION_STYLES = {};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Resolve a user/frontend style name ("Word Cut", "word-cut", "beasty"…)
// to a template, or null for legacy/custom settings.
function resolveCaptionStyle(name) {
  if (!name) return null;
  return resolveAnyBangerStyle(name) || resolveBangerStyle(name) || { ...BANGER_TEMPLATES[0] };
}

function listCaptionStyles() {
  return listBangerStyles();
}

// Auto Edit only: all 48 caption-studio styles resolve there, even though
// the Captions page lists only the 8 kept styles. Unknown -> Risk Taker.
function resolveAutoEditCaptionStyle(name) {
  if (!name) return null;
  return resolveAnyBangerStyle(name) || { ...BANGER_TEMPLATES[0] };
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
  if (customize.animation) {
    // Unknown key = a removed pre-2026-12-30 animation saved by the user;
    // fall back to Pop so old projects/settings keep rendering.
    t.entry = CAPTION_ANIMATIONS.some((a) => a.key === customize.animation)
      ? customize.animation : 'pop';
  }
  if (customize.italic != null) t.italic = !!customize.italic;
  if (customize.underline != null) t.underline = !!customize.underline;
  return t;
}

module.exports = {
  CAPTION_STYLES, CAPTION_FONTS, CAPTION_ANIMATIONS, BANGER_NAMES,
  resolveCaptionStyle, resolveAutoEditCaptionStyle, listCaptionStyles, listCaptionFonts,
  listCaptionAnimations, applyCustomize,
};
