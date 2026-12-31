// Brand kit: a reusable set of clip settings the user saves once
// (look, captions, signature, layout) and applies to future jobs.
// Stored on users.brand_kit (jsonb) — written only via the service-role
// client, because clients have no UPDATE on users (RLS hardening).
const supabase = require('../config/supabase');
const { validateSettings } = require('./settingsSchema');

// Only the "brand" subset of settings belongs in a kit — selection-specific
// fields (clipLength/clipCount/music/endCard) are deliberately excluded.
const KIT_KEYS = [
  'aspectRatio', 'exportSize', 'followFace',
  'captionsEnabled', 'captionStyle', 'captionSize', 'captionOpacity', 'captionShadow',
  'captionX', 'captionY', 'captionBackground', 'captionEffect',
  'textColor', 'highlightColor', 'font', 'primaryFont', 'secondaryFont',
  'captionWordSpacing', 'captionLineSpacing', 'captionLines', 'captionStroke',
  'captionItalic', 'captionUnderline', 'fontWeight', 'captionCase', 'animation',
  'captionLanguage', 'captionPosition',
  'look', 'lookStrength', 'sharpen', 'vintage', 'filmGrain', 'glow', 'vignette',
  'signature',
];

function pickKit(settings) {
  const kit = {};
  for (const k of KIT_KEYS) {
    if (settings[k] !== undefined) kit[k] = settings[k];
  }
  return kit;
}

async function getBrandKit(userId) {
  const { data, error } = await supabase
    .from('users')
    .select('brand_kit')
    .eq('id', userId)
    .single();
  if (error) throw new Error(error.message);
  return data?.brand_kit || null;
}

async function saveBrandKitFor(userId, settings) {
  // Validate first — never persist a kit the renderer would reject
  const validated = validateSettings({ ...(await getBrandKit(userId) || {}), ...settings });
  const source = validated.ok ? validated.settings : settings;
  const kit = pickKit(source);
  const { error } = await supabase
    .from('users')
    .update({ brand_kit: kit })
    .eq('id', userId);
  if (error) throw new Error(error.message);
  return kit;
}

module.exports = { getBrandKit, saveBrandKitFor, pickKit, KIT_KEYS };
