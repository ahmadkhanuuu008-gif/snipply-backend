const supabase = require('../config/supabase');
const { MONTHLY_CREDITS, CREDIT_COSTS, costForWorkflow, needsReset, balanceOf } = require('../services/credits');

// Credits gate: 60 credits/month per signed-in user. A run is blocked when
// the balance cannot cover its cost (balance 0 = limit reached, cannot clip).
// Credits burn only after success (worker / Auto Edit), so failures are free.
// Usage: usageLimit (cost from body settings.workflow) or usageLimit(cost).
function usageLimit(costOrReq, res, next) {
  const fixedCost = typeof costOrReq === 'number' ? costOrReq : null;
  const handler = async (req, res2, next2) => {
    try {
      if (req.body && req.body.draft) return next2();
      const cost = fixedCost ?? costForWorkflow(req.body?.settings?.workflow);
      const { data: user, error } = await supabase
        .from('users')
        .select('credits_used, credits_limit, clips_this_month, last_reset')
        .eq('id', req.user.id)
        .single();
      if (error || !user) return next2();

      if (needsReset(user.last_reset)) {
        await supabase.from('users').update({
          credits_used: 0,
          credits_limit: user.credits_limit > 0 ? user.credits_limit : MONTHLY_CREDITS,
          clips_this_month: 0,
          last_reset: new Date().toISOString(),
        }).eq('id', req.user.id);
        return next2();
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
    } catch {
      next2();
    }
  };
  if (fixedCost !== null) return handler;
  return handler(costOrReq, res, next);
}

module.exports = usageLimit;
