// One Zernio key per user.
//
// A full read-write Zernio key covers posting, scheduling and analytics, so
// Snipply no longer keeps separate "posting" and "analytics" keys. New saves
// store the single key as a plain string (still AES-256-GCM encrypted by the
// caller before it reaches the database).
//
// Existing rows may still decrypt to JSON such as
// {"posting":"...","analytics":"..."} from the old two-key flow. Those rows
// are migrated in code, not destructively rewritten on read: the posting key
// is preferred, and the analytics key is kept as a fallback candidate. That
// means analytics works when only a posting key was saved, posting works when
// only an analytics key was saved, and if the preferred key is later rejected
// by Zernio (401/403) the other saved key is tried instead of losing access.
// The legacy second key is only removed when the user explicitly saves a new
// single key (which replaces the row's contents) or deletes the key (which
// deletes the whole row).

function parseStoredZernioKeys(plain) {
  if (typeof plain !== 'string' || !plain.trim()) return [];

  let candidates = [plain.trim()];
  try {
    const parsed = JSON.parse(plain);
    if (typeof parsed === 'string' && parsed.trim()) {
      candidates = [parsed.trim()];
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // Prefer the old posting key; analytics is the safe fallback. Also
      // accept generic field names in case a future/older writer used them.
      candidates = [parsed.posting, parsed.analytics, parsed.zernio, parsed.apiKey, parsed.key]
        .filter((value) => typeof value === 'string' && value.trim())
        .map((value) => value.trim());
    }
  } catch {
    // Legacy/new format: one plain key string.
  }

  return [...new Set(candidates)];
}

function resolveZernioKey(plain) {
  return parseStoredZernioKeys(plain)[0] || null;
}

function isZernioAuthError(err) {
  return err?.status === 401 || err?.status === 403;
}

// Run an operation with the preferred key. Only an auth rejection falls back
// to the next legacy candidate; other failures (network, validation, quota,
// a post Zernio may already have accepted) are never retried with another key.
async function withZernioKeyFallback(candidates, operation) {
  const keys = [...new Set((candidates || []).filter(Boolean))];
  if (!keys.length) throw new Error('No Zernio key connected');

  let lastError;
  for (let i = 0; i < keys.length; i += 1) {
    try {
      const result = await operation(keys[i]);
      return { apiKey: keys[i], result };
    } catch (err) {
      lastError = err;
      if (!isZernioAuthError(err) || i === keys.length - 1) throw err;
    }
  }
  throw lastError;
}

module.exports = {
  parseStoredZernioKeys,
  resolveZernioKey,
  isZernioAuthError,
  withZernioKeyFallback,
};
