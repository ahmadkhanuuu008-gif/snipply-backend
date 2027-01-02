// Per-clip publish metadata: title, virality score, description, hashtags, tags.
// Deterministic fallback always produces usable metadata from the clip title /
// reason / transcript snippet, so a metadata-agent failure never fails a clip.
// The optional enrichment pass is ONE xkiroJob call for the whole batch.

const STOP = new Set(('the a an and or to of in on for with you your yours is are be being it its this that if then so as at by from have has had do does did will would can could i we they he she them us our my me what when where why how not no yes just like get got make made one two all out up down over about into than too very really').split(' '));

const cleanText = (v, max) => String(v == null ? '' : v)
  .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function sanitizeHashtags(v, max = 8) {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : [];
  const out = [];
  for (const item of raw) {
    const tag = String(item || '').replace(/^#+/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
    if (tag.length < 2) continue;
    const formatted = `#${tag}`;
    if (!out.some((t) => t.toLowerCase() === formatted.toLowerCase())) out.push(formatted);
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeTags(v, max = 12) {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out = [];
  for (const item of raw) {
    const tag = cleanText(String(item || '').replace(/^#+/, ''), 50).toLowerCase();
    if (tag.length < 2 || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= max) break;
  }
  return out;
}

function keywordsFrom(...texts) {
  const counts = new Map();
  for (const text of texts) {
    for (const word of String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)) {
      const w = word.replace(/^-+|-+$/g, '');
      if (w.length < 4 || STOP.has(w) || /^\d+$/.test(w)) continue;
      counts.set(w, (counts.get(w) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([w]) => w);
}

/**
 * Fill any missing metadata deterministically. Existing (sanitized) values win.
 * clip: {title, reason, score, description?, hashtags?, tags?}
 * transcriptSnippet: spoken words inside this clip (optional).
 */
function fallbackMetadata(clip = {}, transcriptSnippet = '') {
  const title = cleanText(clip.title, 120) || 'Highlight clip';
  const reason = cleanText(clip.reason, 300);
  const snippet = cleanText(transcriptSnippet, 400);
  const keywords = keywordsFrom(title, reason, snippet);

  let description = cleanText(clip.description, 500);
  if (!description) {
    description = reason && reason.toLowerCase() !== title.toLowerCase()
      ? reason
      : snippet
        ? `${title} — ${snippet.slice(0, 220)}${snippet.length > 220 ? '…' : ''}`
        : `${title}. Watch the full moment and follow for more clips like this.`;
    description = cleanText(description, 500);
  }

  let hashtags = sanitizeHashtags(clip.hashtags);
  if (hashtags.length < 3) {
    const extra = sanitizeHashtags([...keywords.slice(0, 5), 'shorts', 'viral', 'clips']);
    for (const h of extra) {
      if (hashtags.length >= 6) break;
      if (!hashtags.some((t) => t.toLowerCase() === h.toLowerCase())) hashtags.push(h);
    }
  }

  let tags = sanitizeTags(clip.tags);
  if (tags.length < 3) {
    for (const t of sanitizeTags([...keywords.slice(0, 8), title.toLowerCase(), 'shorts', 'viral clip'])) {
      if (tags.length >= 10) break;
      if (!tags.includes(t)) tags.push(t);
    }
  }

  const scoreNum = Number(clip.score ?? clip.virality_score ?? clip.viralityScore);
  const routing = require('./modelRouting');
  const category = cleanText(clip.category, 60) || routing.categorizeContent(`${title} ${reason} ${snippet}`);
  const summary = cleanText(clip.summary, 300) || routing.summarizeFallback(snippet || description);
  return {
    title,
    category,
    summary,
    socialCaption: cleanText(clip.socialCaption, 400)
      || routing.socialCaptionFallback({ title, description, hashtags }),
    thumbnailText: cleanText(clip.thumbnailText, 40) || routing.thumbnailTextFallback(title),
    moderation: routing.moderateText(`${title} ${description} ${snippet}`),
    // Assessed score wins; otherwise signal-based score that varies per clip
    // (never a constant 50/70 for every clip).
    score: Number.isFinite(scoreNum) && scoreNum > 0 ? Math.max(1, Math.min(100, Math.round(scoreNum))) : signalScore(clip, snippet),
    description,
    hashtags,
    tags,
    hook: cleanText(clip.hook, 90) || undefined,
  };
}

const POWER = ['secret','never','always','stop','mistake','money','free','viral','shocking','truth','nobody','everyone','first','best','worst','how','why','hack','proven','million','rich','fail','success','warning','important','remember','imagine','listen'];
/** Deterministic virality estimate from real clip signals; varies per clip. */
function signalScore(clip = {}, snippet = '') {
  const text = `${clip.title || ''} ${clip.reason || ''} ${snippet || ''}`.toLowerCase();
  const words = text.split(/\s+/).filter(Boolean);
  let score = 42;
  if (/\?/.test(text)) score += 9;
  if (/\d/.test(text)) score += 7;
  if (/!/.test(text)) score += 4;
  score += Math.min(18, POWER.filter((w) => new RegExp(`\\b${w}\\b`).test(text)).length * 3);
  const dur = Number(clip.end) - Number(clip.start);
  if (Number.isFinite(dur) && dur >= 18 && dur <= 50) score += 6;
  else if (Number.isFinite(dur) && dur > 0 && dur < 12) score -= 5;
  if (words.length >= 25) score += 5; else if (words.length < 8) score -= 6;
  if (/[.?!]\s*$/.test(String(snippet || '').trim())) score += 4; // complete thought
  // Stable per-clip jitter from content hash so equal-signal clips differ.
  let h = 0; for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  score += (h % 9) - 4;
  return Math.max(5, Math.min(96, Math.round(score)));
}

/** Sanitize one metadata object coming from an AI response (no fallback fill). */
function sanitizeMetadata(raw = {}) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  if (cleanText(raw.title, 120)) out.title = cleanText(raw.title, 120);
  const score = Number(raw.score ?? raw.viralityScore ?? raw.virality_score);
  if (Number.isFinite(score)) out.score = Math.max(0, Math.min(100, Math.round(score)));
  if (cleanText(raw.description, 500)) out.description = cleanText(raw.description, 500);
  const hashtags = sanitizeHashtags(raw.hashtags);
  if (hashtags.length) out.hashtags = hashtags;
  const tags = sanitizeTags(raw.tags);
  if (tags.length) out.tags = tags;
  if (cleanText(raw.category, 60)) out.category = cleanText(raw.category, 60);
  if (cleanText(raw.summary, 300)) out.summary = cleanText(raw.summary, 300);
  if (cleanText(raw.socialCaption, 400)) out.socialCaption = cleanText(raw.socialCaption, 400);
  if (cleanText(raw.thumbnailText, 40)) out.thumbnailText = cleanText(raw.thumbnailText, 40);
  if (cleanText(raw.hook, 90)) out.hook = cleanText(raw.hook, 90);
  return out;
}

/**
 * One metadata-agent call (xkiroJob 'clipTitle' Fast LLM lane) enriching every clip.
 * Returns clips with metadata merged; on ANY failure returns the
 * deterministic-fallback clips unchanged. Never throws.
 * snippets: array of transcript text per clip (same order).
 */
async function enrichClipMetadata(clips, snippets = [], { xkiroJobImpl } = {}) {
  const base = (clips || []).map((clip, i) => ({ ...clip, ...fallbackMetadata(clip, snippets[i] || '') }));
  if (!base.length) return base;
  // Nothing spoken to base metadata on: deterministic fallback only,
  // never let the agent invent a description from a bare title.
  if (!base.some((c, i) => cleanText(snippets[i], 10) || cleanText(c.reason, 10))) return base;
  try {
    const job = xkiroJobImpl || require('./xkiro').xkiroJob;
    const { parseJson } = require('./xkiro');
    const prompt = [
      'You are the metadata agent for short-form clips. For EACH clip below return publish-ready metadata.',
      'Return ONLY JSON: {"clips":[{"title":"...","score":0,"description":"...","hashtags":["#tag"],"tags":["tag"],"hook":"max 7 words","socialCaption":"ready to post caption","category":"one category","summary":"one sentence","thumbnailText":"2-4 WORDS"}]}',
      'Same order and same count as input. Title <= 80 chars, hooky, no clickbait lies.',
      'Score 0-100 = honest virality estimate. Description 1-2 sentences. 5-8 hashtags, 6-12 tags.',
      'Base everything only on the given title/reason/transcript — never invent facts.',
      JSON.stringify(base.map((c, i) => ({
        title: c.title, reason: cleanText(c.reason, 200), score: c.score,
        transcript: cleanText(snippets[i], 600),
      }))),
    ].join('\n');
    // Ahmad routing: clip title/description/hashtags = Fast LLM lane.
    const { out } = await job('clipTitle', [{ role: 'user', content: prompt }], {
      timeoutMs: 15000,
      validate: (raw) => {
        const parsed = parseJson(raw);
        if (!parsed || !Array.isArray(parsed.clips) || !parsed.clips.length) return false;
        return parsed.clips;
      },
    });
    const agentScores = out.map((o) => Number(o?.score)).filter(Number.isFinite);
    const constantScores = agentScores.length > 1 && new Set(agentScores).size === 1;
    return base.map((clip, i) => {
      const enriched = sanitizeMetadata(out[i] || {});
      // Keep the moment-finder's assessed score unless metadata agent gave one
      // for a clip that only had the neutral fallback.
      const merged = { ...clip, ...enriched };
      if (enriched.score == null || constantScores) merged.score = signalScore(clip, snippets[i] || '');
      return { ...merged, ...fallbackMetadata(merged, snippets[i] || '') };
    });
  } catch (err) {
    console.log(`[metadata] enrichment skipped (${String(err.message || err).slice(0, 120)}) — deterministic metadata kept`);
    return base;
  }
}

/** Merge stored metadata (settings.clipMetadata) under a clip row for APIs.
 * Column values (description/hashtags/tags on the row) win when present. */
function mergeClipMetadata(clip, stored) {
  if (!clip) return clip;
  const meta = stored && typeof stored === 'object' ? stored : {};
  const description = cleanText(clip.description, 500) || cleanText(meta.description, 500) || null;
  const hashtags = sanitizeHashtags(clip.hashtags).length ? sanitizeHashtags(clip.hashtags) : sanitizeHashtags(meta.hashtags);
  const tags = sanitizeTags(clip.tags).length ? sanitizeTags(clip.tags) : sanitizeTags(meta.tags);
  return {
    ...clip,
    title: clip.title || meta.title || clip.title,
    virality_score: clip.virality_score ?? meta.score ?? null,
    description,
    hashtags,
    tags,
    category: clip.category || meta.category || null,
    summary: clip.summary || meta.summary || null,
    socialCaption: clip.socialCaption || meta.socialCaption || null,
    thumbnailText: clip.thumbnailText || meta.thumbnailText || null,
    hook: clip.hook || meta.hook || null,
  };
}

module.exports = {
  cleanText, sanitizeHashtags, sanitizeTags, sanitizeMetadata,
  fallbackMetadata, enrichClipMetadata, mergeClipMetadata, keywordsFrom, signalScore,
};
