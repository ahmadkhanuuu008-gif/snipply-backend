// Reframe layouts: exact output size for every ratio/layout/crop combo.
// Layouts: fill | fit | split | three | four | screenshare | gameplay
// Crop (pre-crop of source): original | 4:3 | 1:1, face-tracked when a
// MediaPipe track is available, otherwise centered.
// Safe-zone framing: eyeline upper third (~32%), face ~47% across (clear of
// right-side buttons), nothing important in top/bottom UI zones.
const { buildReframeChain } = require('./reframe');

const RATIOS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080], '4:5': [1080, 1350], '3:4': [1080, 1440] };
const LAYOUTS = ['fill', 'fit', 'split', 'three', 'four', 'screenshare', 'gameplay'];
const CROPS = ['original', '4:3', '1:1'];
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
// Offsets may legitimately be 0; even() would force 2 and push a
// full-height crop 2px past the frame edge.
const even0 = (n) => Math.max(0, Math.round(n / 2) * 2);
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

function faceCenter(track) {
  if (!track || !track.length) return { x: 0.5, y: 0.5 };
  const avg = (k) => track.reduce((s, p) => s + p[k], 0) / track.length;
  return { x: avg('x') + avg('w') / 2, y: avg('y') + avg('h') / 2 };
}

// Source region after pre-crop, centered on the face.
function sourceRegion(iw, ih, crop, track) {
  if (crop === 'original') return { x: 0, y: 0, w: iw, h: ih };
  const ar = crop === '4:3' ? 4 / 3 : 1;
  let w = iw, h = iw / ar;
  if (h > ih) { h = ih; w = ih * ar; }
  w = even(w); h = even(h);
  const c = faceCenter(track);
  const vertical = h > w;
  return {
    x: even0(clamp(c.x * iw - w * (vertical ? 0.47 : 0.5), 0, iw - w)),
    // faceCenter y is box center; eyes are a bit above it, target upper third
    y: even0(clamp((c.y - 0.03) * ih - h * (vertical ? 0.32 : 0.42), 0, ih - h)),
    w, h,
  };
}

// One cell: crop sub-region of the source region, scale-to-fill cell size.
function cell(region, sub, cw, ch) {
  const sx = even0(region.x + sub.x * region.w), sy = even0(region.y + sub.y * region.h);
  const sw = even(sub.w * region.w), sh = even(sub.h * region.h);
  const vx = ch > cw ? 0.47 : 0.5, vy = ch > cw ? 0.35 : 0.5;
  return `crop=${sw}:${sh}:${sx}:${sy},scale=${cw}:${ch}:force_original_aspect_ratio=increase:flags=lanczos,crop=${cw}:${ch}:(iw-${cw})*${vx}:(ih-${ch})*${vy},setsar=1`;
}

async function buildLayoutFilter({ ratio, layout, crop, iw, ih, fps = 30, track = null }) {
  const [W, H] = RATIOS[ratio];
  const region = sourceRegion(iw, ih, crop, track);
  const full = { x: 0, y: 0, w: 1, h: 1 };

  if (layout === 'fill') {
    if (crop === 'original' && track) {
      const chain = await buildReframeChain({ ratio, followFace: true, track, iw, ih, fps, start: 0 });
      return `[0:v]${chain},scale=${W}:${H}:flags=lanczos,setsar=1[vout]`;
    }
    return `[0:v]${cell(region, full, W, H)}[vout]`;
  }
  if (layout === 'fit') {
    return `[0:v]split=2[bg][fg];` +
      `[bg]${cell(region, full, W, H)},boxblur=40:2,eq=brightness=-0.08[bgb];` +
      `[fg]crop=${region.w}:${region.h}:${region.x}:${region.y},scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fgs];` +
      `[bgb][fgs]overlay=(W-w)/2:(H-h)*0.35,setsar=1[vout]`;
  }
  if (layout === 'split' || layout === 'three') {
    const n = layout === 'split' ? 2 : 3;
    const vertical = H >= W;
    const cw = vertical ? W : even(W / n), ch = vertical ? even(H / n) : H;
    // last cell absorbs rounding so total is exact
    const parts = [];
    for (let i = 0; i < n; i++) {
      const sub = vertical ? { x: i / n, y: 0, w: 1 / n, h: 1 } : { x: 0, y: i / n, w: 1, h: 1 / n };
      const w = !vertical && i === n - 1 ? W - cw * (n - 1) : cw;
      const h = vertical && i === n - 1 ? H - ch * (n - 1) : ch;
      parts.push(`[s${i}]${cell(region, sub, w, h)}[c${i}]`);
    }
    const labels = Array.from({ length: n }, (_, i) => `[s${i}]`).join('');
    const outs = Array.from({ length: n }, (_, i) => `[c${i}]`).join('');
    return `[0:v]split=${n}${labels};${parts.join(';')};${outs}${vertical ? 'vstack' : 'hstack'}=inputs=${n},setsar=1[vout]`;
  }
  if (layout === 'four') {
    const cw = even(W / 2), ch = even(H / 2);
    const subs = [{ x: 0, y: 0, w: .5, h: .5 }, { x: .5, y: 0, w: .5, h: .5 }, { x: 0, y: .5, w: .5, h: .5 }, { x: .5, y: .5, w: .5, h: .5 }];
    const sizes = [[cw, ch], [W - cw, ch], [cw, H - ch], [W - cw, H - ch]];
    const parts = subs.map((sub, i) => `[s${i}]${cell(region, sub, sizes[i][0], sizes[i][1])}[c${i}]`);
    return `[0:v]split=4[s0][s1][s2][s3];${parts.join(';')};` +
      `[c0][c1][c2][c3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0,setsar=1[vout]`;
  }
  // screenshare / gameplay: main fills frame, face cam overlay (face-centered square)
  const camW = even(W * (layout === 'screenshare' ? 0.34 : 0.28));
  const camH = even(camW * 4 / 3);
  const margin = even(Math.min(W, H) * 0.03);
  // Face cam in the safe zone: never bottom (description) or right (buttons).
  const ox = margin;
  const oy = even(H * 0.14);
  const c = faceCenter(track);
  const camSide = Math.min(region.w, region.h);
  const camRegion = {
    x: even0(clamp(c.x * iw - camSide / 2, region.x, region.x + region.w - camSide)),
    y: even0(clamp(c.y * ih - camSide / 2, region.y, region.y + region.h - camSide)),
    w: even(camSide), h: even(camSide),
  };
  return `[0:v]split=2[main][cam];` +
    `[main]${cell(region, full, W, H)}[mainf];` +
    `[cam]${cell(camRegion, full, camW, camH)}[camf];` +
    `[mainf][camf]overlay=${ox}:${oy},setsar=1[vout]`;
}

module.exports = { RATIOS, LAYOUTS, CROPS, buildLayoutFilter, sourceRegion };
