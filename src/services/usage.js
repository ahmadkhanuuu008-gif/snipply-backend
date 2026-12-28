// Clip-slot usage accounting.
// Counters live in public.usage and are only mutated through the atomic
// security-definer RPCs claim_clip_slot / refund_clip_slot (see migration),
// so parallel requests can't exceed a limit and clients can't edit counters.
const crypto = require('crypto');
const supabase = require('../config/supabase');

function intEnv(name, fallback) {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// All limit numbers come from env vars (requirement: configurable)
function limitsFor(isGuest) {
  return {
    userLimit: isGuest ? intEnv('GUEST_MONTHLY_LIMIT', 30) : intEnv('USER_MONTHLY_LIMIT', 10),
    ipLimit: isGuest ? intEnv('GUEST_IP_MONTHLY_LIMIT', 5) : 0,
    dailyLimit: isGuest ? intEnv('GUEST_DAILY_LIMIT', 20) : 0,
  };
}

// Hashed IP (peppered sha256) — raw IPs are never stored
function hashIp(ip) {
  if (!ip) return null;
  const pepper = process.env.IP_HASH_SECRET || 'snipply-ip-pepper';
  return crypto.createHash('sha256').update(`${pepper}|${ip}`).digest('hex');
}

// Supabase marks anonymous users with is_anonymous=true on the user object
function isGuestUser(user) {
  return user?.is_anonymous === true;
}

function monthPeriod(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function nextResetIso() {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1)).toISOString();
}

// Atomically reserve one clip slot. Throws on RPC failure; caller must
// refundSlot() if the job never gets queued.
async function claimSlot({ userId, isGuest, ipHash }) {
  const { userLimit, ipLimit, dailyLimit } = limitsFor(isGuest);
  const { data, error } = await supabase.rpc('claim_clip_slot', {
    p_user_id: userId,
    p_is_guest: isGuest,
    p_ip_hash: ipHash,
    p_user_limit: userLimit,
    p_ip_limit: ipLimit,
    p_daily_limit: dailyLimit,
  });
  if (error) throw new Error(`usage claim failed: ${error.message}`);
  return { ...(data || {}), limit: userLimit };
}

// Return a reserved slot (failed jobs are not charged)
async function refundSlot({ userId, isGuest, ipHash }) {
  try {
    const { error } = await supabase.rpc('refund_clip_slot', {
      p_user_id: userId,
      p_is_guest: isGuest,
      p_ip_hash: ipHash,
    });
    if (error) console.error('[usage] refund failed:', error.message);
  } catch (err) {
    console.error('[usage] refund failed:', err.message);
  }
}

async function getUsage({ userId, isGuest }) {
  const period = monthPeriod();
  const { data } = await supabase
    .from('usage')
    .select('clips_used')
    .eq('scope', 'user')
    .eq('key', userId)
    .eq('period', period)
    .limit(1);
  const used = data?.[0]?.clips_used || 0;
  const limit = limitsFor(isGuest).userLimit;
  return {
    clips_used: used,
    clips_limit: limit,
    clips_remaining: Math.max(0, limit - used),
    resets_on: nextResetIso(),
    is_guest: isGuest,
  };
}

// Human message for a rejected claim
function limitMessage(claim) {
  if (claim.reason === 'daily_limit') {
    return "Today's free guest clips are all used up. Try again tomorrow, or sign in for a bigger monthly limit.";
  }
  if (claim.reason === 'ip_limit') {
    return `This network has used its ${claim.limit ?? ''} free guest clips this month. Sign in for your own limit — resets on the 1st.`;
  }
  const limit = claim.limit ?? 10;
  return `You have used your ${limit} free clips this month. Resets on the 1st. Snipply is free forever — come back next month!`;
}

module.exports = {
  claimSlot,
  refundSlot,
  getUsage,
  limitsFor,
  hashIp,
  isGuestUser,
  monthPeriod,
  nextResetIso,
  limitMessage,
};
