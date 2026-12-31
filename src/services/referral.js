// Snipply referral: invite link ?ref=<inviter user id>. When a NEW user
// signs up through it and starts using Snipply (first signed-in claim),
// the inviter automatically gets +1000 credits added to their remaining
// credits for that month (3600 + 1000 = 4600). Anti-abuse: once per new
// user (DB unique invitee_id), no self-referral, invitee account must be
// new (<=30 days), max 20 rewarded friends per inviter per month.
const supabase = require('../config/supabase');
const { MONTHLY_CREDITS, balanceOf } = require('./credits');

const REFERRAL_BONUS = 1000;
const MAX_REWARDED_PER_MONTH = 20;
const NEW_USER_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function monthKey(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

async function claimReferral(invitee, ref, db = supabase, now = new Date()) {
  if (!ref || typeof ref !== 'string' || !UUID_RE.test(ref)) return { ok: false, code: 'invalid_ref' };
  if (ref === invitee.id) return { ok: false, code: 'self_referral' };
  const created = invitee.created_at ? new Date(invitee.created_at).getTime() : NaN;
  if (!Number.isFinite(created) || now.getTime() - created > NEW_USER_WINDOW_MS) {
    return { ok: false, code: 'not_new_user' };
  }
  // Inviter must be a real Snipply user.
  const { data: inviter } = await db.from('users')
    .select('id, credits_used, credits_limit, last_reset, referral_bonus_credits, referral_bonus_month')
    .eq('id', ref).single();
  if (!inviter) return { ok: false, code: 'inviter_not_found' };

  // Monthly cap per inviter.
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const { count } = await db.from('referrals')
    .select('id', { count: 'exact', head: true })
    .eq('inviter_id', ref).gte('created_at', monthStart);
  if ((count || 0) >= MAX_REWARDED_PER_MONTH) return { ok: false, code: 'monthly_cap' };

  // Once per new user: unique invitee_id makes repeats a no-op conflict.
  const { error: insertError } = await db.from('referrals')
    .insert({ inviter_id: ref, invitee_id: invitee.id, credits_awarded: REFERRAL_BONUS });
  if (insertError) {
    if (/duplicate|unique/i.test(insertError.message || '')) return { ok: false, code: 'already_claimed' };
    throw new Error(insertError.message);
  }

  // Award: +1000 on top of remaining credits this month.
  const mk = monthKey(now);
  const bonus = (inviter.referral_bonus_month === mk ? (inviter.referral_bonus_credits || 0) : 0) + REFERRAL_BONUS;
  const { error: awardError } = await db.from('users')
    .update({ referral_bonus_credits: bonus, referral_bonus_month: mk })
    .eq('id', ref);
  if (awardError) {
    // Roll back the claim row so a retry can still award.
    await db.from('referrals').delete().eq('invitee_id', invitee.id);
    throw new Error(awardError.message);
  }
  const after = balanceOf({ ...inviter, referral_bonus_credits: bonus, referral_bonus_month: mk }, now);
  return { ok: true, code: 'awarded', credits_awarded: REFERRAL_BONUS, inviter_balance: after.balance, inviter_limit: after.limit };
}

async function referralStats(userId, db = supabase) {
  const { data: rows } = await db.from('referrals')
    .select('credits_awarded, created_at').eq('inviter_id', userId);
  const list = rows || [];
  return {
    bonus_per_friend: REFERRAL_BONUS,
    monthly_credits: MONTHLY_CREDITS,
    friends_joined: list.length,
    credits_earned: list.reduce((s, r) => s + (r.credits_awarded || 0), 0),
    invite_link: `https://snipplytools.vercel.app/signup?ref=${userId}`,
  };
}

module.exports = { REFERRAL_BONUS, MAX_REWARDED_PER_MONTH, monthKey, claimReferral, referralStats };
