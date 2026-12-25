// Caption style templates adapted from Clipmint (MIT License,
// Copyright (c) 2026 Bennett Church / BencStudio)
// https://github.com/bennettc1213/clipmint-app — web/app.js TEMPLATES.
// Adapted from canvas rendering traits to ASS (libass) subtitle styles.
// Fonts fall back gracefully if not installed on the host (Docker ships
// DejaVu Sans; install the named Google Fonts for an exact match).

const CAPTION_STYLES = {
  hustle:    { name: 'Hustle',      font: 'Montserrat',       bold: true,  per: 3, upper: true,  stroke: 0.20, shadow: 0.06, entry: 'pop',   activeColor: true,  activeScale: 0.10, hi: '#ffd600', hi2: '#2bff88' },
  bounce:    { name: 'Bounce',      font: 'Luckiest Guy',     bold: false, per: 2, upper: true,  stroke: 0.24, shadow: 0.09, entry: 'pop',   activeColor: true,  activeScale: 0.16, scale: 1.12, tilt: true, hi: '#ffe600', hi2: '#39ff6a' },
  highlight: { name: 'Highlighter', font: 'Archivo Black',    bold: false, per: 3, upper: true,  stroke: 0.13, entry: 'pop',   box: true, boxText: '#000000', activeScale: 0.06, hi: '#a6ff00', hi2: '#ff6a3d' },
  neon:      { name: 'Neon',        font: 'Poppins',          bold: true,  per: 3, upper: false, glow: true, entry: 'fade',  shadow: 0.03, activeColor: true, activeScale: 0.06, hi: '#00e5ff', hi2: '#ff3df0' },
  deepdive:  { name: 'Deep Dive',   font: 'Poppins',          bold: true,  per: 6, upper: false, lower: true, dim: true, activeColor: true, shadow: 0.05, entry: 'slide', scale: 0.86, hi: '#6ef3ff', hi2: '#ffd23f' },
  karaoke:   { name: 'Karaoke',     font: 'Montserrat',       bold: true,  per: 5, upper: false, wipe: true, stroke: 0.16, entry: 'fade', scale: 0.90, hi: '#19e08a', hi2: '#ffd23f' },
  cinema:    { name: 'Cinema',      font: 'Bebas Neue',       bold: false, per: 3, upper: true,  reveal: true, spacing: 0.04, shadow: 0.08, entry: 'none', scale: 1.35, hi: '#ffcc33', hi2: '#ff5a36' },
  marker:    { name: 'Marker',      font: 'Permanent Marker', bold: false, per: 3, upper: false, stroke: 0.14, underline: true, entry: 'pop', activeScale: 0.08, hi: '#ffe14d', hi2: '#ff4d6d' },
  clean:     { name: 'Clean',       font: 'Figtree',          bold: true,  per: 7, upper: false, pill: true, entry: 'fade', activeColor: true, scale: 0.78, hi: '#ffe14d', hi2: '#7dffb2' },
};

// Resolve a user/frontend style name ("Hustle", "deep-dive", "karaoke"…)
// to a template, or null for legacy/custom settings.
function resolveCaptionStyle(name) {
  if (!name) return null;
  const key = String(name).toLowerCase().replace(/[^a-z]/g, '');
  for (const [k, t] of Object.entries(CAPTION_STYLES)) {
    if (k === key || t.name.toLowerCase().replace(/[^a-z]/g, '') === key) {
      return { key: k, ...t };
    }
  }
  return null;
}

function listCaptionStyles() {
  return Object.entries(CAPTION_STYLES).map(([key, t]) => ({
    key, name: t.name, font: t.font, wordsPerLine: t.per,
    highlight: t.hi, highlight2: t.hi2, uppercase: !!t.upper,
  }));
}

module.exports = { CAPTION_STYLES, resolveCaptionStyle, listCaptionStyles };
