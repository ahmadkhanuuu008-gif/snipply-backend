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
  'IBM Plex Mono','Inter','Inter ExtraBold','Instrument Serif','Italiana','Jost','Kalam','Karla','Lato',
  'Libre Baskerville','Libre Franklin','Lora','Manrope','Merriweather','Montserrat',
  'Montserrat Alternates','M PLUS Rounded 1c','Mukta','Mulish','Nanum Brush Script',
  'Noto Sans JP','Noto Sans KR','Noto Sans SC','Noto Serif','Nunito','Open Sans',
  'Oswald','Outfit','Pacifico','Playfair Display','Poppins','PT Serif','Quicksand',
  'Raleway','Roboto','Roboto Condensed','Roboto Mono','Roboto Slab','Rubik',
  'Sacramento','Sansita Swashed','Source Serif 4','Space Grotesk','Spartan',
  'Urbanist','Work Sans','Yanone Kaffeesatz',
  'Plus Jakarta Sans','Baloo 2','Kanit','Allura','Kaushan Script','Lexend','League Spartan','Teko','Bangers','Luckiest Guy','Lilita One','Titan One','Patua One','Bungee','Abril Fatface','Permanent Marker','Caveat','Lobster Two','Londrina Solid','Noto Nastaliq Urdu','Noto Sans Devanagari',
]; // 100 fonts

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
  { key: 'letter-rise', name: 'Letter Rise' },
  { key: 'letter-drop', name: 'Letter Drop' },
  { key: 'letter-spring', name: 'Letter Spring' },
  { key: 'letter-flip', name: 'Letter Flip' },
  { key: 'letter-glide', name: 'Letter Glide' },
  { key: 'settle', name: 'Settle' },
  { key: 'bouncy-reveal', name: 'Bouncy Reveal' },
  { key: 'bounce-left', name: 'Bounce Left' },
  { key: 'bounce-right', name: 'Bounce Right' },
  { key: 'bounce-down', name: 'Bounce Down' },
  { key: 'rise', name: 'Rise' },
  { key: 'drift', name: 'Drift' },
  { key: 'sweep', name: 'Sweep' },
  { key: 'launch', name: 'Launch' },
  { key: 'blur-fade', name: 'Blur Fade' },
  { key: 'blur-reveal', name: 'Blur Reveal' },
  { key: 'blur-unfold', name: 'Blur Unfold' },
  { key: 'blur-lift', name: 'Blur Lift' },
  { key: 'focus-settle', name: 'Focus Settle' },
  { key: 'letter-rush', name: 'Letter Rush' },
  { key: 'flicker', name: 'Flicker' },
  { key: 'fade', name: 'Fade' },
  // Smooth After-Effects-style set (clean-room spring/eased versions)
  { key: 'bouncy-drop', name: 'Bouncy Drop' },
  { key: 'word-by-word', name: 'Word by Word' },
  { key: 'wheel', name: 'Wheel' },
  { key: 'slide-down', name: 'Slide Down' },
  { key: 'bounce-left-in', name: 'Bounce Left In' },
  { key: 'bounce-right-in', name: 'Bounce Right In' },
  { key: 'reveal', name: 'Reveal' },
  { key: 'fade-down', name: 'Fade Down' },
  { key: 'blur', name: 'Blur' },
  { key: 'hop', name: 'Hop' },
  { key: 'slide-right', name: 'Slide Right In' },
  { key: 'slide-upward', name: 'Slide Upward' },
  { key: 'random', name: 'Random' },
  { key: 'blur-word', name: 'Blur Word' },
  { key: 'elastic', name: 'Elastic' },
  { key: 'wave', name: 'Wave' },
  { key: 'typewriter-wipe', name: 'Typewriter Wipe' },
]; // 45 animations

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
  // ── 47 clean-room template styles (smooth, one spoken word highlighted) ──
  blueberry: S('Blueberry', 'Baloo 2', { per:3, effect:'keyword', stack:true, keywordScale:0.62, accentFont:'Playfair Display', accentItalic:true, entry: 'bouncy-reveal', hi: '#7c8cff', text:'#ffffff', stroke: 0.22, shadow: 0.08, glow:true }),
  realestate: S('Real Estate', 'Oswald', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'DM Serif Display', accentItalic:true, entry: 'slide-upward', hi: '#d4af37', text:'#ffffff', stroke: 0.20, shadow: 0.08, upper:true, spacing:0.03 }),
  bluecard: S('Blue Card', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.5, accentFont:'Caveat', entry: 'slide-right', hi: '#38bdf8', text:'#ffffff', stroke: 0.18, shadow: 0.08, backdrop:true }),
  fire: S('Fire', 'Anton', { per:3, effect:'keyword', stack:true, keywordScale:0.7, accentFont:'Playfair Display', accentItalic:true, entry: 'bouncy-drop', hi: '#ff6a00', hi2:'#ff2d2d', text:'#ffffff', stroke: 0.28, shadow: 0.10, glow:true, upper:true, scale:1.15 }),
  flashy: S('Flashy', 'Archivo Black', { entry: 'flicker', hi: '#ffe600', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true }),
  gapcut: S('Gap Cut', 'Anton', { entry: 'letter-rush', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,per:2 }),
  bouncytrendy: S('Bouncy Trendy', 'Baloo 2', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'Caveat', entry: 'hop', hi: '#ff5da2', text:'#ffffff', stroke: 0.22, shadow: 0.08 }),
  attention: S('Attention', 'Anton', { per:3, effect:'keyword', stack:true, keywordScale:0.75, accentFont:'DM Serif Display', accentItalic:true, entry: 'bouncy-drop', hi: '#ffd600', hi2:'#ff2d2d', text:'#ffffff', stroke: 0.30, shadow: 0.10, upper:true, scale:1.12 }),
  tradingbro: S('Trading Bro', 'Bebas Neue', { per:3, effect:'keyword', stack:true, keywordScale:0.65, accentFont:'Playfair Display', accentItalic:true, entry: 'bounce-left-in', hi: '#22ff88', text:'#ffffff', stroke: 0.24, shadow: 0.08, glow:true, upper:true, scale:1.15 }),
  portugal: S('Portugal', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'Caveat', entry: 'wheel', hi: '#22c55e', hi2:'#ef4444', text:'#ffffff', stroke: 0.22, shadow: 0.08 }),
  crazy: S('Crazy', 'Fredoka', { per:3, effect:'keyword', stack:true, keywordScale:0.7, accentFont:'Caveat', entry: 'random', hi: '#e879f9', hi2:'#22d3ee', text:'#ffffff', stroke: 0.26, shadow: 0.10, glow:true, tilt:true }),
  devinjatho2: S('Devin Jatho 2.0', 'Montserrat', { entry: 'letter-rise', hi: '#facc15', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,activeScale:0.14 }),
  newdelhi: S('New Delhi', 'Oswald', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'slide-down', hi: '#fb923c', hi2:'#22c55e', text:'#ffffff', stroke: 0.22, shadow: 0.08, upper:true }),
  risktaker: S('Risk Taker', 'Teko', { entry: 'launch', hi: '#ef4444', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,scale:1.2 }),
  devinjatho: S('Devin Jatho', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'word-by-word', hi: '#38bdf8', text:'#ffffff', stroke: 0.20, shadow: 0.08, activeScale:0.14 }),
  ishowspeed: S('IShowSpeed', 'Luckiest Guy', { entry: 'bounce-left', hi: '#ff3b30', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true }),
  techbro: S('Tech Bro', 'Space Grotesk', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'blur-word', hi: '#22d3ee', text:'#ffffff', stroke: 0.20, shadow: 0.08, glow:true }),
  shadowtext: S('Shadow Text', 'Archivo Black', { entry: 'settle', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, shadow:0.22,upper:true }),
  auraglow: S('Aura Glow', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.62, accentFont:'Playfair Display', accentItalic:true, entry: 'blur', hi: '#c084fc', hi2:'#f472b6', text:'#ffffff', stroke: 0.16, shadow: 0.10, glow:true }),
  foodie2: S('Foodie 2.0', 'Fredoka', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'Caveat', entry: 'hop', hi: '#ffb020', hi2:'#ff6a00', text:'#ffffff', stroke: 0.24, shadow: 0.08 }),
  wordbyword: S('Word by Word', 'Inter', { entry: 'fade', hi: '#ffd600', activeColor: true, stroke: 0.12, shadow: 0.05, per:3,activeScale:0.16 }),
  ramish: S('Ramish', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'fade-down', hi: '#4ade80', text:'#ffffff', stroke: 0.20, shadow: 0.08 }),
  realshamani: S('Real Shamani', 'Oswald', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'reveal', hi: '#f59e0b', text:'#ffffff', stroke: 0.24, shadow: 0.08, upper:true }),
  business: S('Business', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'slide-upward', hi: '#60a5fa', text:'#ffffff', stroke: 0.20, shadow: 0.08 }),
  tokyo: S('Tokyo', 'Archivo Black', { entry: 'letter-rush', hi: '#ff2e63', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,hi2:'#08d9d6' }),
  inkcard: S('Ink Card', 'Permanent Marker', { entry: 'sweep', hi: '#111111', activeColor: true, stroke: 0.12, shadow: 0.05, backdrop:true,text:'#111111' }),
  elite: S('Elite', 'Playfair Display', { entry: 'blur-unfold', hi: '#d4af37', activeColor: true, stroke: 0.12, shadow: 0.05, italic:true }),
  focuspro: S('Focus', 'Inter', { entry: 'focus-settle', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, effect:'focus' }),
  afterglow: S('Afterglow', 'Outfit', { entry: 'blur-fade', hi: '#fb7185', activeColor: true, stroke: 0.12, shadow: 0.05, glow:true }),
  transparent: S('Transparent', 'Manrope', { entry: 'fade', hi: '#e2e8f0', activeColor: true, stroke: 0.12, shadow: 0.05, dim:true }),
  trendy2: S('Trendy 2', 'Baloo 2', { entry: 'wave', hi: '#a3e635', activeColor: true, stroke: 0.12, shadow: 0.05 }),
  viral: S('Viral', 'Anton', { entry: 'pop', hi: '#ffe600', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,activeScale:0.2,scale:1.12 }),
  spotlight: S('Spotlight', 'Montserrat', { entry: 'focus-settle', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, glow:true,upper:true }),
  greenpop: S('Green Pop', 'Fredoka', { entry: 'pop', hi: '#22ff66', activeColor: true, stroke: 0.12, shadow: 0.05, activeScale:0.18 }),
  duo: S('Duo', 'Poppins', { entry: 'bounce-right', hi: '#38bdf8', activeColor: true, stroke: 0.12, shadow: 0.05, hi2:'#f472b6' }),
  glass: S('Glass', 'Plus Jakarta Sans', { entry: 'blur-lift', hi: '#bae6fd', activeColor: true, stroke: 0.12, shadow: 0.05, backdrop:true }),
  simpleclean: S('Simple', 'Inter', { entry: 'fade', hi: '#ffd600', activeColor: true, stroke: 0.12, shadow: 0.05, per:4,scale:0.92 }),
  podcast: S('Podcast', 'Lexend', { entry: 'settle', hi: '#facc15', activeColor: true, stroke: 0.12, shadow: 0.05, per:5,scale:0.9 }),
  afteredit: S('After Edit', 'Archivo', { entry: 'drift', hi: '#a78bfa', activeColor: true, stroke: 0.12, shadow: 0.05 }),
  foodie: S('Foodie', 'Lilita One', { entry: 'bounce-down', hi: '#ff8a00', activeColor: true, stroke: 0.12, shadow: 0.05 }),
  markerpro: S('Marker', 'Permanent Marker', { entry: 'sweep', hi: '#ffe14d', activeColor: true, stroke: 0.12, shadow: 0.05, underline:true }),
  creative: S('Creative', 'Kaushan Script', { entry: 'letter-drop', hi: '#f472b6', activeColor: true, stroke: 0.12, shadow: 0.05, scale:1.15 }),
  framepop: S('Frame Pop', 'Archivo Black', { entry: 'pop', hi: '#fde047', activeColor: true, stroke: 0.12, shadow: 0.05, box:true,boxText:'#000000' }),
  gamer: S('Gamer', 'Bungee', { entry: 'letter-flip', hi: '#22ff66', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true }),
  ripple: S('Ripple', 'Quicksand', { entry: 'wave', hi: '#38bdf8', activeColor: true, stroke: 0.12, shadow: 0.05 }),
  gaming: S('Gaming', 'Teko', { entry: 'launch', hi: '#a3e635', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,scale:1.18 }),
  businessfacelock: S('Business Face Lock', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.58, accentFont:'Playfair Display', accentItalic:true, entry: 'bounce-right-in', hi: '#facc15', text:'#ffffff', stroke: 0.22, shadow: 0.08, glow:true }),
  realestateluxury: S('Real Estate Luxury', 'Playfair Display', { per:3, effect:'keyword', stack:true, keywordScale:0.5, accentFont:'Caveat', entry: 'fade-down', hi: '#e7c873', text:'#ffffff', stroke: 0.16, shadow: 0.08, italic:true, glow:true }),
  realestatebold: S('Real Estate Bold', 'Anton', { per:3, effect:'keyword', stack:true, keywordScale:0.68, accentFont:'DM Serif Display', accentItalic:true, entry: 'bouncy-drop', hi: '#ffffff', hi2:'#d4af37', text:'#ffffff', stroke: 0.30, shadow: 0.10, upper:true, scale:1.12 }),
  skyline: S('Skyline', 'Bebas Neue', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'slide-upward', hi: '#7dd3fc', text:'#ffffff', stroke: 0.22, shadow: 0.08, upper:true, spacing:0.04, scale:1.25 }),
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
    effect: t.effect || null, stack: !!t.stack,
    keywordScale: t.keywordScale || 0, accentFont: t.accentFont || null,
    accentItalic: !!t.accentItalic, textColor: t.text || '#ffffff',
    glow: !!t.glow, stroke: t.stroke || 0, shadow: t.shadow || 0,
    scale: t.scale || 1, backdrop: !!t.backdrop, tilt: !!t.tilt,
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
