// Snipply credits: every signed-in user gets 60 credits/month.
// Costs are designed so a full AI clipping run (~10 runs/month) is the
// main spend; captions-only and Auto Edit runs are cheaper.
// Credits burn only after a job succeeds, so failed jobs are free.
const supabase = require('../config/supabase');

const MONTHLY_CREDITS = (() => {
  const n = parseInt(process.env.MONTHLY_CREDITS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 60;
})();

const CREDIT_COSTS = { clipping: 6, captions: 3, autoEdit: 3 };

function costForWorkflow(workflow) {
  if (workflow === 'captions') return CREDIT_COSTS.captions;
  if (workflow === 'auto-edit') return CREDIT_COSTS.autoEdit;
  return CREDIT_COSTS.clipping;
}

function needsReset(lastReset, now = new Date()) {
  if (!lastReset) return true;
  const d = new Date(lastReset);
  return d.getMonth() !== now.getMonth() || d.getFullYear() !== now.getFullYear();
}

function balanceOf(user) {
  const limit = user?.credits_limit > 0 ? user.credits_limit : MONTHLY_CREDITS;
  const used = needsReset(user?.last_reset) ? 0 : (user?.credits_used || 0);
  return { balance: Math.max(0, limit - used), used, limit };
}

async function getCredits(userId) {
  const { data: user } = await supabase
    .from('users')
    .select('credits_used, credits_limit, last_reset')
    .eq('id', userId)
    .single();
  const { balance, used, limit } = balanceOf(user);
  const now = new Date();
  return {
    balance,
    credits_balance: balance,
    credits_used: used,
    credits_limit: limit,
    costs: CREDIT_COSTS,
    resets_on: new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
  };
}

// Burn credits after a successful job (also keeps the legacy clip counter).
async function burnCredits(userId, cost) {
  try {
    const { data: u } = await supabase
      .from('users')
      .select('credits_used, credits_limit, clips_this_month, last_reset')
      .eq('id', userId)
      .single();
    if (!u) return;
    const reset = needsReset(u.last_reset);
    await supabase.from('users').update({
      credits_used: (reset ? 0 : (u.credits_used || 0)) + cost,
      credits_limit: u.credits_limit > 0 ? u.credits_limit : MONTHLY_CREDITS,
      clips_this_month: (reset ? 0 : (u.clips_this_month || 0)) + 1,
      ...(reset ? { last_reset: new Date().toISOString() } : {}),
    }).eq('id', userId);
  } catch (err) {
    console.error('[credits] burn failed:', err.message);
  }
}

module.exports = { MONTHLY_CREDITS, CREDIT_COSTS, costForWorkflow, needsReset, balanceOf, getCredits, burnCredits };
