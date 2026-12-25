// "Look" color grades + film-look effect filters (ffmpeg filtergraph parts).
// Every slider maps to a real ffmpeg filter so the output genuinely matches
// the chosen settings. Strength (0-100, default 50) scales each look's
// parameters: k = strength/100.

const LOOKS = {
  original: () => [],

  teal_orange: (k) => [
    `colorbalance=rs=${f(0.25 * k)}:gs=${f(-0.05 * k)}:bs=${f(-0.20 * k)}:rh=${f(-0.12 * k)}:gh=${f(0.03 * k)}:bh=${f(0.18 * k)}`,
    `eq=saturation=${f(1 + 0.10 * k)}:contrast=${f(1 + 0.06 * k)}`,
  ],

  warm_film: (k) => [
    `colorbalance=rm=${f(0.14 * k)}:bm=${f(-0.12 * k)}:rh=${f(0.06 * k)}:bh=${f(-0.05 * k)}`,
    `eq=saturation=${f(1 - 0.18 * k)}:contrast=${f(1 - 0.04 * k)}`,
  ],

  golden_hour: (k) => [
    `colorbalance=rh=${f(0.16 * k)}:gh=${f(0.06 * k)}:bh=${f(-0.15 * k)}:rm=${f(0.10 * k)}:bm=${f(-0.08 * k)}`,
    `eq=brightness=${f(0.03 * k)}:saturation=${f(1 + 0.15 * k)}`,
  ],

  cool_night: (k) => [
    `colorbalance=rs=${f(0.05 * k)}:bs=${f(0.20 * k)}:rh=${f(-0.10 * k)}:bh=${f(0.12 * k)}`,
    `eq=brightness=${f(-0.04 * k)}:saturation=${f(1 - 0.12 * k)}`,
  ],

  clean_pop: (k) => [
    `eq=contrast=${f(1 + 0.25 * k)}:saturation=${f(1 + 0.35 * k)}:brightness=${f(0.01 * k)}`,
  ],

  black_white: (k) => [`hue=s=${f(1 - k)}`],

  vintage_film: (k) => [
    `hue=s=${f(1 - 0.55 * k)}`,
    `colorbalance=rm=${f(0.10 * k)}:bm=${f(-0.06 * k)}:rh=${f(0.05 * k)}`,
    `curves=master=0/${f(0.06 * k)}/1/${f(1 - 0.05 * k)}`,
  ],

  soft_matte: (k) => [
    `curves=master=0/${f(0.10 * k)}/0.5/${f(0.5 + 0.03 * k)}/1/${f(1 - 0.08 * k)}`,
    `eq=saturation=${f(1 - 0.15 * k)}`,
  ],

  vivid: (k) => [
    `eq=contrast=${f(1 + 0.20 * k)}:saturation=${f(1 + 0.45 * k)}:gamma=${f(1 - 0.04 * k)}`,
  ],
};

// Format a number for ffmpeg filter args (trim float noise)
function f(n) {
  return String(Math.round(n * 1000) / 1000);
}

/** Look name → array of linear ffmpeg filters (empty for original/unknown). */
function lookFilters(look, strength = 50) {
  const fn = LOOKS[String(look || 'original')];
  if (!fn) return [];
  const k = Math.min(100, Math.max(0, Number(strength) || 0)) / 100;
  return k === 0 ? [] : fn(k);
}

/**
 * Film-look effect sliders (0-100 each, 0 = off).
 * Returns { linear: string[], graph: string } — `graph` is an optional
 * split/blend glow block that must be appended to the filter_complex
 * (it needs branching pads, so it can't sit in a plain -vf chain).
 */
function effectFilters({ sharpen = 0, vintage = 0, filmGrain = 0, glow = 0, vignette = 0 } = {}) {
  const linear = [];
  const v = (x) => Math.min(100, Math.max(0, Number(x) || 0)) / 100;

  const sh = v(sharpen);
  if (sh > 0) linear.push(`unsharp=5:5:${f(1.4 * sh)}:5:5:0`);

  const vi = v(vintage);
  if (vi > 0) {
    linear.push(`hue=s=${f(1 - 0.35 * vi)}`);
    linear.push(`eq=saturation=${f(1 - 0.2 * vi)}:contrast=${f(1 - 0.08 * vi)}:brightness=${f(0.02 * vi)}`);
    linear.push(`colorbalance=rm=${f(0.10 * vi)}:bm=${f(-0.08 * vi)}`);
  }

  const gr = v(filmGrain);
  if (gr > 0) linear.push(`noise=alls=${Math.round(14 * gr)}:allf=t+u`);

  const vg = v(vignette);
  if (vg > 0) linear.push(`vignette=angle=${f((Math.PI / 4) * vg)}`);

  // Glow needs split → blend (screen), so it is returned as a graph block
  const gl = v(glow);
  const graph = gl > 0
    ? `split[glA][glB];[glB]gblur=sigma=${f(6 + 18 * gl)}[glBlur];[glA][glBlur]blend=all_mode=screen:all_opacity=${f(0.55 * gl)}`
    : '';

  return { linear, graph };
}

/**
 * Build the FULL video filter_complex for a final render.
 * @param {object} opts
 *   linear  - array of linear filters (crop/scale/pad, look, effects)
 *   graph   - optional glow block (already formatted, no trailing ;)
 *   assPath - optional .ass subtitle path (relative to cwd)
 *   drawtext - optional drawtext filter string (relative textfile)
 * @returns {string} filter_complex string (labels [vout])
 */
function buildVideoGraph({ linear = [], graph = '', assPath = '', drawtext = '' } = {}) {
  const parts = [];
  const chain = linear.filter(Boolean).join(',');
  let head = chain ? `[0:v]${chain}` : '[0:v]';

  if (graph) {
    // head must feed the split; the blend result becomes the new head
    parts.push(`${head}${graph.startsWith('split') ? ';' : ','}${graph}[glOut]`);
    head = '[glOut]';
  }
  if (assPath) {
    parts.push(`${head},ass=filename='${assPath}'[vA]`);
    head = '[vA]';
  }
  if (drawtext) {
    parts.push(`${head},${drawtext}[vB]`);
    head = '[vB]';
  }
  const label = head.startsWith('[') && head.endsWith(']') ? head.slice(1, -1) : null;
  if (parts.length === 0) {
    // no branching, no burn — plain linear graph
    return chain ? `${chain}[vout]` : 'null[vout]';
  }
  if (label && label !== '0:v') parts.push(`[${label}]null[vout]`);
  else parts.push(`${head}[vout]`);
  return parts.join(';');
}

module.exports = { lookFilters, effectFilters, buildVideoGraph, LOOKS };
