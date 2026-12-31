// Zernio keys: SEPARATE keys per purpose — posting, scheduler, analytics —
// stored as one encrypted JSON object in the existing zernio_keys row:
//   {"posting":"...","scheduler":"...","analytics":"..."}
// (null = that purpose not connected; the row is deleted when all are null.)
//
// Backward compatibility with rows written by older flows:
// - Plain string key: counts as connected for ALL three purposes. Saving or
//   deleting one purpose materializes it into the other purposes first, so
//   touching one purpose never disconnects the others.
// - Legacy JSON {"posting":"...","analytics":"..."} (no scheduler field):
//   scheduler resolves to the posting key (scheduled posts used it before),
//   and either legacy key can serve a missing purpose, as before. The first
//   save/delete rewrites the row in the explicit three-purpose format.
// New-format rows never cross-fall-back: a missing purpose is a clear error
// naming that purpose, and post-now / scheduled / analytics each use only
// their own key.

const PURPOSES = ['posting', 'scheduler', 'analytics'];
const isPurpose = (v) => PURPOSES.includes(v);
const cleanKey = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Parse the decrypted stored value.
 * @returns {{explicit:{posting:?string,scheduler:?string,analytics:?string},
 *            plain:?string, legacyPair:boolean}}
 */
function parseZernioStored(plain) {
  const empty = { explicit: { posting: null, scheduler: null, analytics: null }, plain: null, legacyPair: false };
  if (typeof plain !== 'string' || !plain.trim()) return empty;
  try {
    const parsed = JSON.parse(plain);
    if (typeof parsed === 'string' && parsed.trim()) return { ...empty, plain: parsed.trim() };
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const explicit = {
        posting: cleanKey(parsed.posting) || cleanKey(parsed.zernio) || cleanKey(parsed.apiKey) || cleanKey(parsed.key),
        scheduler: cleanKey(parsed.scheduler),
        analytics: cleanKey(parsed.analytics),
      };
      // Legacy two-key rows have no scheduler field at all; new rows always
      // write all three fields (null when disconnected).
      const legacyPair = !Object.prototype.hasOwnProperty.call(parsed, 'scheduler');
      return { explicit, plain: null, legacyPair };
    }
  } catch {
    // Plain single key string.
  }
  return { ...empty, plain: plain.trim() };
}

/** Resolve the key that serves one purpose, or null when not connected. */
function resolvePurposeKey(plain, purpose) {
  if (!isPurpose(purpose)) return null;
  const { explicit, plain: plainKey, legacyPair } = parseZernioStored(plain);
  if (explicit[purpose]) return explicit[purpose];
  if (plainKey) return plainKey; // plain counts as all purposes
  if (legacyPair) {
    // Old flow: either saved key served every feature; scheduler used posting.
    return explicit.posting || explicit.analytics || null;
  }
  return null;
}

/** {posting:{connected,keyHint},scheduler:{...},analytics:{...}} for status APIs. */
function zernioKeyStatus(plain) {
  const keys = {};
  for (const purpose of PURPOSES) {
    const key = resolvePurposeKey(plain, purpose);
    keys[purpose] = { connected: Boolean(key), keyHint: key ? `…${key.slice(-4)}` : null };
  }
  return keys;
}

function anyZernioKey(plain) {
  return resolvePurposeKey(plain, 'posting')
    || resolvePurposeKey(plain, 'scheduler')
    || resolvePurposeKey(plain, 'analytics');
}

// Materialize the effective map before a save/delete so legacy/plain rows
// keep working for the purposes the user is not touching.
function materialize(plain) {
  const { explicit, plain: plainKey, legacyPair } = parseZernioStored(plain);
  if (plainKey) return { posting: plainKey, scheduler: plainKey, analytics: plainKey };
  const map = { ...explicit };
  if (legacyPair && !map.scheduler) map.scheduler = map.posting || map.analytics || null;
  return map;
}

const serialize = (map) => JSON.stringify({
  posting: map.posting || null, scheduler: map.scheduler || null, analytics: map.analytics || null,
});
const hasAny = (map) => PURPOSES.some((p) => map[p]);

/** New stored string after saving one purpose (others preserved). */
function setPurposeKey(plain, purpose, apiKey) {
  if (!isPurpose(purpose)) throw new Error(`purpose must be one of: ${PURPOSES.join(', ')}`);
  const map = materialize(plain);
  map[purpose] = cleanKey(apiKey);
  return serialize(map);
}

/** New stored string after removing one purpose, or null when none remain. */
function removePurposeKey(plain, purpose) {
  if (!isPurpose(purpose)) throw new Error(`purpose must be one of: ${PURPOSES.join(', ')}`);
  const map = materialize(plain);
  map[purpose] = null;
  return hasAny(map) ? serialize(map) : null;
}

function missingPurposeMessage(purpose) {
  return `Connect your Zernio ${purpose} key first (Social accounts / Analytics settings).`;
}

// ── Legacy helpers (kept for older callers/tests) ────────────────────────────
function parseStoredZernioKeys(plain) {
  const { explicit, plain: plainKey } = parseZernioStored(plain);
  return [...new Set([explicit.posting, explicit.scheduler, explicit.analytics, plainKey].filter(Boolean))];
}
function resolveZernioKey(plain) {
  return anyZernioKey(plain);
}
function isZernioAuthError(err) {
  return err?.status === 401 || err?.status === 403;
}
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
  PURPOSES, isPurpose, parseZernioStored, resolvePurposeKey, zernioKeyStatus,
  anyZernioKey, setPurposeKey, removePurposeKey, missingPurposeMessage,
  parseStoredZernioKeys, resolveZernioKey, isZernioAuthError, withZernioKeyFallback,
};
