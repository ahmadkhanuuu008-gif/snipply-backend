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
const S = (name, font, o = {}) => ({ name, font, bold: true, per: 3, entry: 'pop', hi: '#ffd600', hi2: '#2bff88', ...o });

const CAPTION_STYLES = {
  // ── Original 9 (DO NOT rename keys — existing clips/settings use them) ──
  hustle:    S('Hustle', 'Montserrat', { upper: true, stroke: 0.20, shadow: 0.06, activeColor: true, activeScale: 0.10 }),
  highlight: S('Highlighter', 'Archivo Black', { bold: false, upper: true, stroke: 0.13, box: true, boxText: '#000000', activeScale: 0.06, hi: '#a6ff00', hi2: '#ff6a3d' }),
  neon:      S('Neon', 'Poppins', { glow: true, entry: 'blur-in', shadow: 0.03, activeColor: true, activeScale: 0.06, hi: '#00e5ff', hi2: '#ff3df0' }),
  cinema:    S('Cinema', 'Bebas Neue', { bold: false, upper: true, reveal: true, spacing: 0.04, entry: 'none', scale: 1.35, hi: '#ffcc33', hi2: '#ff5a36' }),
  marker:    S('Marker', 'Kalam', { bold: false, stroke: 0.14, underline: true, activeScale: 0.08, hi: '#ffe14d', hi2: '#ff4d6d' }),
  clean:     S('Clean', 'Figtree', { per: 7, pill: true, entry: 'blur-in', activeColor: true, scale: 0.78, hi: '#ffe14d', hi2: '#7dffb2' }),

  // ── 45 short-form styles (karaoke below is shared with the original 9) ──
  wordcut:        S('Word Cut', 'Inter', { per: 2, upper: true, stroke: 0.22, shadow: 0.07, entry: 'none', activeColor: false }),
  markersweep:    S('Marker Sweep', 'Archivo Black', { bold: false, upper: true, box: true, boxText: '#ffffff', hi: '#a855f7', hi2: '#ec4899', entry: 'highlight' }),
  negativekeywords: S('Negative Keywords', 'Archivo', { upper: true, effect: 'keyword', text: '#ffffff', hi: '#000000', outline: '#ffffff', entry: 'pop' }),
  karaoke:        S('Karaoke', 'Montserrat', { per: 5, wipe: true, stroke: 0.16, entry: 'blur-in', scale: 0.90, hi: '#19e08a', hi2: '#ffd23f' }),
  mozi:           S('Mozi', 'Poppins', { per: 3, activeColor: true, hi: '#22c55e', stroke: 0.18 }),
  simple:         S('Simple', 'Oswald', { bold: false, per: 4, upper: true, stroke: 0.10, entry: 'blur-in', scale: 1.05, spacing: 0.03 }),
  softbuild:      S('Soft Build', 'Dancing Script', { bold: false, per: 3, entry: 'blur-in', scale: 1.2, reveal: true, hi: '#f9a8d4' }),
  typewriter:     S('Typewriter', 'Roboto Mono', { per: 4, effect: 'typewriter', entry: 'none', scale: 0.9, hi: '#ffffff' }),
  glide:          S('Glide', 'Manrope', { per: 3, entry: 'slide-in-from-left', activeColor: true, hi: '#38bdf8' }),
  editorial:      S('Editorial', 'Playfair Display', { per: 4, effect: 'keyword', hi: '#d4af37', entry: 'blur-in', scale: 0.95 }),
  beasty:         S('Beasty', 'Archivo Black', { bold: false, italic: true, per: 3, upper: true, stroke: 0.28, shadow: 0.08, scale: 1.18, activeColor: true, activeScale: 0.12, hi: '#22ff66', hi2: '#ffe600' }),
  thinkmedia:     S('Think Media', 'Inter', { per: 5, pill: true, entry: 'blur-in', scale: 0.85, activeColor: true, hi: '#facc15' }),
  deepdiver:      S('Deep Diver', 'Inter', { per: 4, bar: true, text: '#000000', hi: '#000000', entry: 'slide-up', scale: 0.9 }),
  youshaei:       S('Youshaei', 'Montserrat', { per: 3, upper: true, stroke: 0.2, activeColor: true, activeScale: 0.08, hi: '#22c55e' }),
  podp:           S('Pod P', 'Poppins', { per: 5, entry: 'blur-in', scale: 0.88, activeColor: true, hi: '#fde047' }),
  punch:          S('Punch', 'Anton', { bold: false, per: 2, upper: true, stroke: 0.26, entry: 'pop', activeScale: 0.22, scale: 1.15, hi: '#ff3b30' }),
  retro3d:        S('Retro 3D', 'Archivo Black', { bold: false, per: 3, upper: true, effect: 'retro3d', hi: '#ff6ec7', hi2: '#00e5ff' }),
  focus:          S('Focus', 'Inter', { per: 4, effect: 'focus', entry: 'focus-settle', hi: '#ffffff' }),
  withbackdrop:   S('With Backdrop', 'Montserrat', { per: 4, backdrop: true, entry: 'fade-in', activeColor: true, hi: '#facc15' }),
  elastic:        S('Elastic', 'Fredoka', { per: 3, effect: 'elastic', entry: 'scale-up', hi: '#fb7185' }),
  handheld:       S('Handheld', 'Archivo', { per: 3, effect: 'handheld', entry: 'bounce', hi: '#facc15' }),
  stackcut:       S('Stack Cut', 'Anton', { bold: false, per: 3, upper: true, effect: 'stack', entry: 'pop', scale: 1.1 }),
  negativetext:   S('Negative Text', 'Archivo', { per: 3, upper: true, effect: 'negative', text: '#ffffff', hi: '#ffffff', entry: 'blur-in' }),
  glitchinfinite: S('Glitch Infinite', 'Space Grotesk', { per: 3, effect: 'glitch', entry: 'flicker-in', hi: '#ff003c', hi2: '#ffe600' }),
  blurswitch:     S('Blur Switch', 'Inter', { per: 3, entry: 'blur-fade', activeColor: true, hi: '#c084fc' }),
  fontshuffle:    S('Font Shuffle', 'Instrument Serif', { italic: true, per: 3, effect: 'shuffle', entry: 'pop', hi: '#facc15' }),
  decode:         S('Decode', 'IBM Plex Mono', { per: 3, effect: 'decode', text: '#111111', hi: '#00c853', bg: '#ffffff', entry: 'none', layout:'card' }),
  comic:          S('Comic', 'Fredoka', { per: 3, effect: 'comic', backdrop: true, text: '#111111', hi: '#f97316', entry: 'pop' }),
  blurin:         S('Blur In', 'Inter', { per: 3, entry: 'blur-in', activeColor: true, hi: '#e2e8f0' }),
  babysteps:      S('Baby Steps', 'Quicksand', { per: 3, entry: 'settle-up', text: '#ffffff', outline: '#ec4899', stroke: 0.3, hi: '#ec4899' }),
  sunset:         S('Sunset', 'Archivo Black', { bold: false, per: 3, upper: true, effect: 'gradient', hi: '#ec4899', hi2: '#ffffff', entry: 'pop' }),

  // ── Lime Pop: white mixed-case words, lime-green keywords popping larger,
  //    black outline/shadow, energetic word-by-word pop (clean-room) ──
  limepop:        S('Lime Pop', 'Fredoka', { per: 3, effect: 'keyword', keywordScale: 0.18, text: '#ffffff', outline: '#000000', stroke: 0.30, shadow: 0.10, scale: 1.12, activeScale: 0.18, entry: 'pop', hi: '#b6ff2e', hi2: '#b6ff2e' }),
  // ── 47 clean-room template styles (smooth, one spoken word highlighted) ──
  blueberry: S('Blueberry', 'Baloo 2', { per:3, effect:'keyword', stack:true, keywordScale:0.62, accentFont:'Playfair Display', accentItalic:true, entry: 'bouncy-reveal', hi: '#7c8cff', text:'#ffffff', stroke: 0.22, shadow: 0.08, glow:true }),
  realestate: S('Real Estate', 'Oswald', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'DM Serif Display', accentItalic:true, entry: 'slide-up-words', hi: '#d4af37', text:'#ffffff', stroke: 0.20, shadow: 0.08, upper:true, spacing:0.03 }),
  bluecard: S('Blue Card', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.5, accentFont:'Caveat', entry: 'slide-in-right', hi: '#38bdf8', text:'#ffffff', stroke: 0.18, shadow: 0.08, backdrop:true }),
  fire: S('Fire', 'Anton', { per:3, effect:'keyword', stack:true, keywordScale:0.7, accentFont:'Playfair Display', accentItalic:true, entry: 'bounce-down', hi: '#ff6a00', hi2:'#ff2d2d', text:'#ffffff', stroke: 0.28, shadow: 0.10, glow:true, upper:true, scale:1.15 }),
  flashy: S('Flashy', 'Archivo Black', { entry: 'flicker-in', hi: '#ffe600', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true, layout:'flash-box',box:true,boxText:'#000000' }),
  gapcut: S('Gap Cut', 'Anton', { entry: 'letter-rush', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,per:2, layout:'gap',spacing:0.12 }),
  attention: S('Attention', 'Anton', { per:3, effect:'keyword', stack:true, keywordScale:0.75, accentFont:'DM Serif Display', accentItalic:true, entry: 'bounce-down', hi: '#ffd600', hi2:'#ff2d2d', text:'#ffffff', stroke: 0.30, shadow: 0.10, upper:true, scale:1.12 }),
  tradingbro: S('Trading Bro', 'Bebas Neue', { per:3, effect:'keyword', stack:true, keywordScale:0.65, accentFont:'Playfair Display', accentItalic:true, entry: 'bounce-left', hi: '#22ff88', text:'#ffffff', stroke: 0.24, shadow: 0.08, glow:true, upper:true, scale:1.15 }),
  portugal: S('Portugal', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'Caveat', entry: 'wave', hi: '#22c55e', hi2:'#ef4444', text:'#ffffff', stroke: 0.22, shadow: 0.08 }),
  crazy: S('Crazy', 'Fredoka', { per:3, effect:'keyword', stack:true, keywordScale:0.7, accentFont:'Caveat', entry: 'blur-reveal-random', hi: '#e879f9', hi2:'#22d3ee', text:'#ffffff', stroke: 0.26, shadow: 0.10, glow:true, tilt:true }),
  devinjatho2: S('Devin Jatho 2.0', 'Montserrat', { entry: 'letter-rise', hi: '#facc15', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,activeScale:0.14, layout:'underline',underline:true }),
  risktaker: S('Risk Taker', 'Teko', { entry: 'launch-up', hi: '#ef4444', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,scale:1.2, layout:'tilt-bold',tilt:true }),
  devinjatho: S('Devin Jatho', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'word-by-word', hi: '#38bdf8', text:'#ffffff', stroke: 0.20, shadow: 0.08, activeScale:0.14 }),
  ishowspeed: S('IShowSpeed', 'Luckiest Guy', { entry: 'bounce-left', hi: '#ff3b30', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true, layout:'huge',scale:1.28 }),
  techbro: S('Tech Bro', 'Space Grotesk', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'blur-reveal-words', hi: '#22d3ee', text:'#ffffff', stroke: 0.20, shadow: 0.08, glow:true }),
  shadowtext: S('Shadow Text', 'Archivo Black', { entry: 'settle-up', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, shadow:0.22,upper:true, layout:'deep-shadow' }),
  auraglow: S('Aura Glow', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.62, accentFont:'Playfair Display', accentItalic:true, entry: 'blur-in', hi: '#c084fc', hi2:'#f472b6', text:'#ffffff', stroke: 0.16, shadow: 0.10, glow:true }),
  foodie2: S('Foodie 2.0', 'Fredoka', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'Caveat', entry: 'bounce', hi: '#ffb020', hi2:'#ff6a00', text:'#ffffff', stroke: 0.24, shadow: 0.08 }),
  wordbyword: S('Word by Word', 'Inter', { entry: 'fade-in', hi: '#ffd600', activeColor: true, stroke: 0.12, shadow: 0.05, per:3,activeScale:0.16, layout:'single-word',per:1 }),
  ramish: S('Ramish', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'slide-down', hi: '#4ade80', text:'#ffffff', stroke: 0.20, shadow: 0.08 }),
  realshamani: S('Real Shamani', 'Oswald', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'word-by-word', hi: '#f59e0b', text:'#ffffff', stroke: 0.24, shadow: 0.08, upper:true }),
  business: S('Business', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.55, accentFont:'Playfair Display', accentItalic:true, entry: 'slide-up-words', hi: '#60a5fa', text:'#ffffff', stroke: 0.20, shadow: 0.08 }),
  tokyo: S('Tokyo', 'Archivo Black', { entry: 'letter-rush', hi: '#ff2e63', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,hi2:'#08d9d6', layout:'neon-sign',glow:true }),
  inkcard: S('Ink Card', 'Permanent Marker', { entry: 'sweep-rise', hi: '#111111', activeColor: true, stroke: 0.12, shadow: 0.05, backdrop:true,text:'#111111', layout:'ink-card' }),
  elite: S('Elite', 'Playfair Display', { entry: 'blur-unfold', hi: '#d4af37', activeColor: true, stroke: 0.12, shadow: 0.05, italic:true, layout:'serif-spaced',spacing:0.06 }),
  focuspro: S('Focus', 'Inter', { entry: 'focus-settle', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, effect:'focus', layout:'focus-dim' }),
  afterglow: S('Afterglow', 'Outfit', { entry: 'blur-fade', hi: '#fb7185', activeColor: true, stroke: 0.12, shadow: 0.05, glow:true, layout:'glow-soft' }),
  transparent: S('Transparent', 'Manrope', { entry: 'fade-in', hi: '#e2e8f0', activeColor: true, stroke: 0.12, shadow: 0.05, dim:true, layout:'ghost' }),
  trendy2: S('Trendy 2', 'Baloo 2', { entry: 'wave', hi: '#a3e635', activeColor: true, stroke: 0.12, shadow: 0.05, layout:'tilt-pop',tilt:true }),
  viral: S('Viral', 'Anton', { entry: 'pop', hi: '#ffe600', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,activeScale:0.2,scale:1.12, layout:'viral-box',box:true,boxText:'#000000' }),
  spotlight: S('Spotlight', 'Montserrat', { entry: 'focus-settle', hi: '#ffffff', activeColor: true, stroke: 0.12, shadow: 0.05, glow:true,upper:true, layout:'spotlight',spacing:0.08 }),
  greenpop: S('Green Pop', 'Fredoka', { entry: 'pop', hi: '#22ff66', activeColor: true, stroke: 0.12, shadow: 0.05, activeScale:0.18, layout:'green-pop' }),
  duo: S('Duo', 'Poppins', { entry: 'bounce-right', hi: '#38bdf8', activeColor: true, stroke: 0.12, shadow: 0.05, hi2:'#f472b6', layout:'duo-color' }),
  glass: S('Glass', 'Plus Jakarta Sans', { entry: 'blur-lift', hi: '#bae6fd', activeColor: true, stroke: 0.12, shadow: 0.05, backdrop:true, layout:'glass-card' }),
  simpleclean: S('Simple', 'Inter', { entry: 'fade-in', hi: '#ffd600', activeColor: true, stroke: 0.12, shadow: 0.05, per:4,scale:0.92, layout:'clean-pill',pill:true }),
  podcast: S('Podcast', 'Lexend', { entry: 'settle-up', hi: '#facc15', activeColor: true, stroke: 0.12, shadow: 0.05, per:5,scale:0.9, layout:'podcast-pill',pill:true }),
  afteredit: S('After Edit', 'Archivo', { entry: 'drift-glide', hi: '#a78bfa', activeColor: true, stroke: 0.12, shadow: 0.05, layout:'italic-glide',italic:true }),
  foodie: S('Foodie', 'Lilita One', { entry: 'bounce-down', hi: '#ff8a00', activeColor: true, stroke: 0.12, shadow: 0.05, layout:'foodie-tilt',tilt:true }),
  markerpro: S('Marker', 'Permanent Marker', { entry: 'sweep-rise', hi: '#ffe14d', activeColor: true, stroke: 0.12, shadow: 0.05, underline:true, layout:'marker-line' }),
  creative: S('Creative', 'Kaushan Script', { entry: 'letters-drop-in', hi: '#f472b6', activeColor: true, stroke: 0.12, shadow: 0.05, scale:1.15, layout:'script-overlap' }),
  framepop: S('Frame Pop', 'Archivo Black', { entry: 'pop', hi: '#fde047', activeColor: true, stroke: 0.12, shadow: 0.05, box:true,boxText:'#000000', layout:'frame-box' }),
  gamer: S('Gamer', 'Bungee', { entry: 'letters-flip-up', hi: '#22ff66', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true, layout:'gamer-glow',glow:true }),
  ripple: S('Ripple', 'Quicksand', { entry: 'wave', hi: '#38bdf8', activeColor: true, stroke: 0.12, shadow: 0.05, layout:'ripple-wave' }),
  gaming: S('Gaming', 'Teko', { entry: 'launch-up', hi: '#a3e635', activeColor: true, stroke: 0.12, shadow: 0.05, upper:true,scale:1.18, layout:'gaming-tilt',tilt:true,glow:true }),
  businessfacelock: S('Business Face Lock', 'Nunito', { per:3, effect:'keyword', stack:true, keywordScale:0.58, accentFont:'Playfair Display', accentItalic:true, entry: 'bounce-right', hi: '#facc15', text:'#ffffff', stroke: 0.22, shadow: 0.08, glow:true }),
  realestateluxury: S('Real Estate Luxury', 'Playfair Display', { per:3, effect:'keyword', stack:true, keywordScale:0.5, accentFont:'Caveat', entry: 'slide-down', hi: '#e7c873', text:'#ffffff', stroke: 0.16, shadow: 0.08, italic:true, glow:true }),
  movie: S('Movie', 'Bebas Neue', { per:3, upper:true, spacing:0.05, scale:1.3, glow:true, entry:'blur-in', hi:'#00e5ff', hi2:'#ff3df0', text:'#ffffff', stroke:0.18, shadow:0.12, layout:'movie-neon', activeColor:true, activeScale:0.12 }),
  pureart: S('Pure Art', 'Playfair Display', { per:3, effect:'keyword', stack:true, keywordScale:0.58, accentFont:'Great Vibes', accentItalic:true, entry:'blur-unfold', hi:'#e8c39e', hi2:'#ffffff', text:'#ffffff', stroke:0.14, shadow:0.10, italic:true, glow:true, layout:'art-script' }),
  skyline: S('Skyline', 'Bebas Neue', { per:3, effect:'keyword', stack:true, keywordScale:0.6, accentFont:'DM Serif Display', accentItalic:true, entry: 'slide-up-words', hi: '#7dd3fc', text:'#ffffff', stroke: 0.22, shadow: 0.08, upper:true, spacing:0.04, scale:1.25 }),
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
    glow: !!t.glow, stroke: t.stroke || 0, shadow: t.shadow || 0, layout: t.layout || (t.stack?'stack-keyword':t.box?'box':t.pill?'pill':t.backdrop?'card':'line'), bg: t.bg || null, italic: !!t.italic, underline: !!t.underline, spacing: t.spacing || 0,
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
  CAPTION_STYLES, CAPTION_FONTS, CAPTION_ANIMATIONS,
  resolveCaptionStyle, listCaptionStyles, listCaptionFonts,
  listCaptionAnimations, applyCustomize,
};
