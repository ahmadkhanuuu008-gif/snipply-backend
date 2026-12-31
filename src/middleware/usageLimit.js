const supabase = require('../config/supabase');
const { MONTHLY_CREDITS, CREDIT_COSTS, costForWorkflow, needsReset, balanceOf } = require('../services/credits');

// Credits gate: 3600 credits/month per signed-in user. A run is blocked when
// the balance cannot cover its cost (balance 0 = limit reached, cannot clip).
// Credits burn only after success (worker / Auto Edit), so failures are free.
// Usage: usageLimit (cost from body settings.workflow) or usageLimit(cost).
function usageLimit(costOrReq, res, next) {
  const fixedCost = typeof costOrReq === 'number' ? costOrReq : null;
  const handler = async (req, res2, next2) => {
    try {
      // No draft bypass: draft creation is gated like a run (fail closed).
      const cost = fixedCost ?? costForWorkflow(req.body?.settings?.workflow);
      const { data: user, error } = await supabase
        .from('users')
        .select('credits_used, credits_limit, clips_this_month, last_reset, referral_bonus_credits, referral_bonus_month')
        .eq('id', req.user.id)
        .single();
      if (error || !user) {
        console.error('[credits] balance lookup failed — failing closed:', error?.message || 'user row missing');
        return res2.status(503).json({ error: 'Credits check unavailable — try again shortly', code: 'credits_check_failed' });
      }

      if (needsReset(user.last_reset)) {
        const { error: resetError } = await supabase.from('users').update({
          credits_used: 0,
          credits_limit: Math.max(user.credits_limit > 0 ? user.credits_limit : 0, MONTHLY_CREDITS),
          clips_this_month: 0,
          last_reset: new Date().toISOString(),
        }).eq('id', req.user.id);
        if (resetError) {
          console.error('[credits] monthly reset failed — failing closed:', resetError.message);
          return res2.status(503).json({ error: 'Credits check unavailable — try again shortly', code: 'credits_check_failed' });
        }
        user.credits_used = 0;
        if (!(user.credits_limit >= MONTHLY_CREDITS)) user.credits_limit = MONTHLY_CREDITS;
      }

      const { balance, used, limit } = balanceOf(user);
      if (balance < cost) {
        const now = new Date();
        return res2.status(429).json({
          error: 'Credits limit reached',
          code: 'credits_exhausted',
          message: `Current balance: ${balance} credits. This needs ${cost} credits, so your limit is reached. Credits refill to ${limit} on the 1st.`,
          balance,
          credits_balance: balance,
          credits_used: used,
          credits_limit: limit,
          cost,
          costs: CREDIT_COSTS,
          resets_on: new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
        });
      }
      req.creditCost = cost;
      next2();
    } catch (err) {
      console.error('[credits] gate error — failing closed:', err.message);
      return res2.status(503).json({ error: 'Credits check unavailable — try again shortly', code: 'credits_check_failed' });
    }
  };
  if (fixedCost !== null) return handler;
  return handler(costOrReq, res, next);
}

module.exports = usageLimit;
