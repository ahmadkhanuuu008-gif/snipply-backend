// Credits usage accounting (3600 credits/month).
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
// Guest access is removed: every signed-in user gets 3600 credits/month.
function limitsFor() {
  return {
    userLimit: Math.max(intEnv('MONTHLY_CREDITS', 0), 3600),
    ipLimit: 0,
    dailyLimit: 0,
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
  const { userLimit, ipLimit, dailyLimit } = limitsFor();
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
  const { getCredits } = require('./credits');
  const credits = await getCredits(userId);
  return { ...credits, is_guest: isGuest };
}

// Human message for a rejected claim
function limitMessage(claim) {
  const balance = claim.balance ?? claim.credits_balance ?? 0;
  return `Current balance: ${balance} credits. Your limit is reached. Credits refill on the 1st.`;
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
