// Claude banger captions (8 kept styles, specs untouched) — ported from caption-studio.html
// CaptionFX engine. Design space 360x180; line = [text,fontCode,size,
// colour|gradient,x,y,extras]. Preview renders this exact spec on canvas;
// backend ASS render approximates the same spec (see captionBanger.js).

const FONT_CODES = {"I": "500 Inter", "J": "800 Inter", "P": "700 Poppins", "Q": "italic 800 Poppins", "M": "900 Montserrat", "N": "600 Montserrat", "T": "italic 900 Montserrat", "A": "400 Anton", "O": "700 Oswald", "H": "italic 500 \"Playfair Display\"", "S": "italic 400 \"Instrument Serif\"", "C": "400 \"Chelsea Market\"", "K": "400 \"Patrick Hand\"", "R": "400 \"Rock Salt\"", "G": "400 \"Gochi Hand\"", "V": "700 Caveat", "B": "400 \"Archivo Black\"", "X": "700 \"Passion One\"", "U": "400 \"Russo One\"", "Z": "700 Syncopate", "E": "italic 800 \"Playfair Display\"", "L": "italic 700 \"Lobster Two\"", "D": "400 \"Permanent Marker\""};
const BANGER_STYLES = {"Blueberry":["rise",[["save this for your","J",30,"#fff",0,-19],["NEXT EDIT","C",48,"#3f8cff",0,23,{"st":"#cfe2ff"}]]],"Real Estate":["rise",[["your","P",25,"#fff",-38,-60],["dream","Q",48,"#0a4dff>#1aa8ff",0,-28,{"i":0,"sh":1}],["new","P",25,"#fff",-30,18],["home","P",48,"#ff4d00>#ff9500",0,50,{"sh":1}]]],"Blue Card":["fade",[["Samsaam","H",68,"#1f3bea",0,-12],["new release today","J",17,"#fff",0,36,{"spread":270}]]],"Fire":["fade",[["BUT THEN SOMEBODY","T",22,"#ffd21a>#ff8a00",0,-17,{"gl":"#ff7a00","sh2":1,"ls":2}],["AT YOUR POSITION","A",38,"#ffe21a>#ff8a00",0,23,{"gl":"#ff6a00","sh2":1}]]],"Flashy":["pop",[["we are the","J",17,"#fff",0,-31,{"spread":260}],["CHAMPIONS","J",48,"#ffe81a",0,8]]],"Gap Cut":["blur",[["this is how you","H",22,"#fff",-45,-38],["overlap","I",70,"#fff",0,-4],["your text","H",42,"#fff",18,36,{"sh":1}]]],"Bouncy Trendy":["pop",[["ONE IDEA","Q",36,"#fff",0,-19,{"w":"italic 500 Inter"}],["TEN HOOKS","T",42,"#c8ff3d|#f1ffd0|#c8ff3d",0,25]]],"Attention":["rise",[["Now pay","N",30,"#fff",0,-21,{"gl":"#ff5a00"}],["ATTENTION.","T",44,"#ff6a00",0,21,{"gl":"#ff3d00","sw":1}]]],"Trading Bro":["blur",[["Trading","P",70,"#ff1a1a>#b00000",0,-9,{"sh":1}],["is not for everyone","J",20,"#fff",0,37]]],"Portugal":["fade",[["stop making","Q",27,"#fff",0,-30],["assumptions","E",25,"#ff1f1f",0,-3],["every day","J",24,"#fff",0,28,{"ul":1}]]],"Crazy":["pop",[["There","J",30,"#fff",-28,-52,{"r":-0.3}],["are","J",32,"#fff",68,30],["one","J",26,"#7db4ff",-90,56,{"r":0.3}]]],"Devin Jatho 2.0":["rise",[["GROW ON","U",35,"#fff",0,-20],["INSTAGRAM","U",38,"#ffc21a|#d63cff",0,21]]],"New Delhi":["fade",[["SUCCESS LOVES","O",42,"#ffee55",0,-16],["the daily hustle","L",30,"#fff",0,25]]],"Risk Taker":["fade",[["NOBODY TALKS ABOUT","O",34,"#ff1f1f",0,-15],["this simple money rule","M",20,"#fff",0,20]]],"Devin Jatho":["slide",[["STOP DOING","T",33,"#fff>#bbb",0,-19,{"sx":1.15}],["THIS NOW","T",36,"#ff2a2a",0,20,{"sx":1.15,"st":"#fff"}]]],"IShowSpeed":["fade",[["YOU DON'T KNOW","M",28,"#fff",0,-18],["HOW TO ORDER*","I",28,"#fff",0,18,{"a":"#ffe81a","o":1,"w":"900 Inter"}]]],"Tech Bro":["rise",[["THIS IS HOW YOU","Z",20,"#fff",0,-27],["CAN EARN MONEY","A",46,"#fff23a",0,18,{"sh":1}]]],"Shadow Text":["pop",[["Shadow","J",68,"#fff51a",-8,-15,{"sh":1}],["text effect","K",29,"#fff",42,30,{"sh":1}]]],"Aura Glow":["fade",[["This is your","J",24,"#fff",-42,-37],["MOMENT","J",60,"#14ff00",0,3,{"gl":"#14ff0066"}],["to shine","J",22,"#fff",66,43]]],"Foodie 2.0":["fade",[["TRY THE","D",17,"#ffe81a",-78,-36,{"r":-0.06}],["BEST BIRYANI","K",49,"#fff",0,1],["IN LAHORE","D",16,"#ffe81a",70,38,{"r":-0.05}]]],"Word by Word":["fade",[["SAY IT WITH CLARITY.","J",27,"#fff",0,0]]],"Ramish":["rise",[["Atjust 19","V",29,"#19d9ff",-62,-41,{"r":-0.1}],["SUCCESS","J",56,"#b9ff1a>#efff6a",0,0],["came early","V",26,"#19d9ff",55,40,{"r":-0.05}]]],"Real Shamani":["blur",[["LIVE WITHOUT REGRET*","M",23,"#fff",0,0,{"gl":"#ffffffcc","a":"#14ff44","cycle":["#14ff44","#1a8cff"]}]]],"Business":["rise",[["Build your","J",24,"#fff",-64,-35],["business","J",66,"#dfffa0>#f4ffe0",0,3],["from anywhere","J",19,"#fff",57,42,{"sh":1}]]],"Tokyo":["rise",[["the right","M",36,"#fff",0,-36],["words* win","M",36,"#fff",0,0,{"a":"#3b6dff"}],["hearts","M",36,"#fff",0,34]]],"Ink Card":["karaoke",[["Learn it once, own it.","P",24,"#111",0,0,{"box":"#fff","dim":"#bbb","w":"600 Poppins"}]]],"Elite":["fade",[["WHAT NOBODY TELLS","N",19,"#fff",0,-18,{"ls":3}],["YOU ABOUT MONEY","X",36,"#ffe14a",0,17]]],"Focus":["pop",[["FOCUS","M",48,"#fff",0,0,{"box":"#1f62f0","pad":18,"sq":1}]]],"Afterglow":["fade",[["BIG DREAMS WIN","B",30,"#ffe81a",0,-8,{"sw":1}],["make it happen","V",22,"#fff",0,22]]],"Transparent":["blur",[["business","I",72,"#c6f56b>#f6ffe6",0,0,{"w":"600 Inter","ls":-2}]]],"Trendy 2":["rise",[["how we","J",21,"#fff",-60,-42],["BUILD","M",62,"#ffd400>#ffee55",0,0],["a dream brand","J",21,"#fff",30,43]]],"Viral":["blur",[["your","Q",34,"#fff",0,-39],["BRAIN","M",48,"#ff9d00>#ffe680",0,0],["loves stories","Q",31,"#fff",0,39]]],"Spotlight":["rise",[["Welcome to the","J",22,"#fff",-27,-39],["FUTURE","J",58,"#78c0ff",0,3],["of video","J",20,"#fff",54,43]]],"Green Pop":["fade",[["OWN THE MOMENT.*","M",28,"#fff",0,0,{"a":"#10e040"}]]],"Duo":["pop",[["this is your","I",29,"#fff",0,-23],["BIG DAY","B",50,"#fff",0,21]]],"Glass":["karaoke",[["clear as glass","J",31,"#fff",0,0,{"box":"#ffffff24","dim":"#888","pad":20}]]],"Simple":["fade",[["TURN UP THE ENERGY.*","O",29,"#fff",0,0,{"a":"#a5d86a"}]]],"Podcast":["fade",[["THE TRUTH IS","B",22,"#fff",0,-33],["NOBODY","B",48,"#fff",0,3],["TALKS ABOUT THIS","B",19,"#777",0,37]]],"After Edit":["blur",[["this one small","V",22,"#fff",-57,-35,{"r":-0.05}],["keyframe","O",66,"#7a00e6|#d9a8ff|#7a00e6",0,4],["brings it alive","V",21,"#fff",52,43,{"r":-0.05}]]],"Foodie":["pop",[["TASTY","R",44,"#ffe81a",0,0,{"r":-0.14}]]],"Marker":["mark",[["Underline what","M",27,"#fff",0,-18,{"hl":"#2563ff"}],["matters most.","M",27,"#fff",0,18,{"hl":"#2563ff"}]]],"Creative":["pop",[["Design your story","I",29,"#f4f4e8",0,0,{"box":"#1d5232","bd":"#cfe8cf"}]]],"Frame Pop":["pop",[["1000 FOLLOWERS","M",29,"#d4ff3d",0,-10],["in one week","J",19,"#fff",0,19]],{"frame":"#b8e62e"}],"Gamer":["slide",[["VICTORY","T",54,"#00e5ff>#7ffaff",0,0,{"st":"#045a75","sh":1}]]],"Ripple":["box",[["FOLLOW ALONG WITH","J",23,"#fff",0,-14,{"hl":"#e11414"}],["EVERY WORD","J",23,"#fff",0,17,{"hl":"#e11414"}]]],"Gaming":["blur",[["The biggest","P",21,"#fff",-20,-38],["DROP","T",60,"#8b5cf6>#ff7ab8",0,2,{"sh":1}],["of the year","P",20,"#fff",32,41]]],"Skyline":["rise",[["how many","N",11,"#fff",38,-52],["Digital","P",23,"#fff",10,-34],["Industries","P",23,"#fff",0,-11],["did you already","N",11,"#fff",-8,8],["come in","N",11,"#fff",16,21],["touch","P",23,"#fff",-32,31],["with","P",23,"#fff",-30,52]]],"Pure Art":["rise",[["You've probably seen","J",14,"#fff",0,-40,{"spread":290}],["Perfection","I",60,"#fff",0,0,{"w":"800 Inter"}],["art of procrastination","J",23,"#d8ff1a",8,30,{"sh":1}]]]};
// Ahmad 2026-12-31: only these 8 styles are listed/resolvable. Removed
// specs stay in BANGER_STYLES untouched; old ids fall back to Risk Taker
// (BANGER_TEMPLATES[0]) in captionStyles/settingsSchema.
const HOVER_NAMES = ['Word Cut', 'Marker Sweep', 'Negative keywords', 'Karaoke', 'Mozi'];
const BANGER_NAMES = ['Risk Taker', 'IShowSpeed', 'Real Shamani', 'Green Pop', 'Simple', 'Duo', 'Tokyo', 'Word by Word', ...HOVER_NAMES];
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ANIM_ENTRY = { rise: 'rise', fade: 'fade-in', pop: 'pop', blur: 'blur-in',
  slide: 'slide-in-from-left', karaoke: 'highlight', mark: 'highlight', box: 'highlight' };
// "500 Inter" / 'italic 800 "Playfair Display"' -> {family, weight, italic}
function parseFont(code, override) {
  const raw = override || FONT_CODES[code] || '800 Inter';
  const m = /^(italic\s+)?(\d00)\s+(.+)$/.exec(raw);
  if (!m) return { family: 'Inter', weight: 800, italic: false };
  return { italic: !!m[1], weight: Number(m[2]), family: m[3].replace(/"/g, '') };
}
const firstColor = (col) => String(col || '#ffffff').split(/[>|]/)[0];
function heroLine(lines) { return lines.reduce((a, l) => (l[2] > a[2] ? l : a), lines[0]); }
function bangerTemplate(name) {
  const [anim, lines, opt] = BANGER_STYLES[name];
  const hero = heroLine(lines), hf = parseFont(hero[1], hero[6] && hero[6].w);
  const totalWords = lines.reduce((a, l) => a + l[0].split(' ').length, 0);
  const accent = lines.map((l) => l[6] && (l[6].a || l[6].hl)).find(Boolean);
  const heroCol = firstColor(hero[3]);
  return {
    key: norm(name), name, font: hf.family, bold: hf.weight >= 600, italic: hf.italic,
    per: totalWords, entry: ANIM_ENTRY[anim] || 'pop',
    hi: heroCol.toLowerCase() === '#fff' || heroCol.toLowerCase() === '#ffffff' ? (accent || '#ffd600') : heroCol,
    hi2: accent || heroCol, text: '#ffffff',
    upper: /[A-Z]/.test(hero[0]) && hero[0] === hero[0].toUpperCase(),
    glow: lines.some((l) => l[6] && l[6].gl), stroke: 0.12, shadow: 0.06,
    scale: 1, posY: 0.71, width: 0.92, effect: 'banger',
    banger: { anim, lines, frame: (opt && opt.frame) || null },
  };
}
const HOVER_META = {
  'Word Cut': { font:'Inter', bold:true, per:1, hi:'#ffffff', upper:false, stroke:0 },
  'Marker Sweep': { font:'Bebas Neue', bold:false, per:3, hi:'#b7a6ee', upper:true, stroke:0 },
  'Negative keywords': { font:'Archivo Black', bold:false, per:3, hi:'#b08068', upper:true, stroke:0 },
  'Karaoke': { font:'Montserrat', bold:true, per:3, hi:'#16f52e', upper:true, stroke:0.16 },
  'Mozi': { font:'Montserrat', bold:true, per:3, hi:'#16f52e', upper:true, stroke:0.16 },
};
function hoverTemplate(name){ const m=HOVER_META[name]; return { key:norm(name), name, font:m.font, bold:m.bold, italic:false,
  per:m.per, entry:'highlight', hi:m.hi, hi2:m.hi, text:'#ffffff', upper:m.upper, glow:name==='Negative keywords',
  stroke:m.stroke, shadow:0.06, scale:1, posY:0.71, width:0.94, effect:'hover', hover:{ name } }; }
const BANGER_TEMPLATES = BANGER_NAMES.map((n)=> HOVER_META[n] ? hoverTemplate(n) : bangerTemplate(n));
// Auto Edit keeps ALL 48 caption-studio styles selectable (picker/preview/
// render there only); Captions page list stays the 8 above.
const ALL_BANGER_NAMES = Object.keys(BANGER_STYLES);
const ALL_BANGER_TEMPLATES = ALL_BANGER_NAMES.map(bangerTemplate);
function resolveAnyBangerStyle(name) {
  if (!name) return null;
  const key = norm(name);
  return ALL_BANGER_TEMPLATES.find((t) => t.key === key || norm(t.name) === key) || null;
}
function resolveBangerStyle(name) {
  if (!name) return null;
  const key = norm(name);
  return BANGER_TEMPLATES.find((t) => t.key === key || norm(t.name) === key) || null;
}
function listBangerStyles() {
  return BANGER_TEMPLATES.map((t) => ({
    key: t.key, name: t.name, font: t.font, wordsPerLine: t.per,
    highlight: t.hi, highlight2: t.hi2, uppercase: !!t.upper,
    animation: t.entry, bangerAnimation: t.banger ? t.banger.anim : 'hover', effect: t.hover ? 'hover' : 'banger',
    stack: true, keywordScale: 0, accentFont: null, accentItalic: false,
    textColor: t.text, glow: !!t.glow, stroke: t.stroke, shadow: t.shadow,
    layout: t.hover ? 'hover' : 'banger', bg: null, italic: !!t.italic, underline: false,
    spacing: 0, scale: 1, backdrop: false, tilt: false, posY: t.posY,
    width: t.width, alignLeft: false, semanticColors: null, glowColor: null, halo: false,
  }));
}
module.exports = { BANGER_STYLES, BANGER_NAMES, HOVER_NAMES, HOVER_META, BANGER_TEMPLATES, FONT_CODES,
  ALL_BANGER_NAMES, ALL_BANGER_TEMPLATES, resolveAnyBangerStyle,
  parseFont, firstColor, resolveBangerStyle, listBangerStyles, norm };
