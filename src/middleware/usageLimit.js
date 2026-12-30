const supabase = require('../config/supabase');

// 30 clips/month per signed-in user (USER_MONTHLY_LIMIT can override).
// Counters live on public.users.clips_this_month and are incremented only
// after a job succeeds (video worker / Auto Edit), so failed jobs are free.
function monthlyLimit() {
  const n = parseInt(process.env.USER_MONTHLY_LIMIT ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

module.exports = async (req, res, next) => {
  try {
    // Draft records (configure settings before processing) do not count.
    if (req.body && req.body.draft) return next();

    const limit = monthlyLimit();
    const { data: user, error } = await supabase
      .from('users')
      .select('clips_this_month, last_reset')
      .eq('id', req.user.id)
      .single();

    if (error || !user) return next();

    const now = new Date();
    const lastReset = user.last_reset ? new Date(user.last_reset) : null;
    const needsReset =
      !lastReset ||
      lastReset.getMonth() !== now.getMonth() ||
      lastReset.getFullYear() !== now.getFullYear();

    if (needsReset) {
      await supabase
        .from('users')
        .update({ clips_this_month: 0, last_reset: now.toISOString() })
        .eq('id', req.user.id);
      return next();
    }

    if ((user.clips_this_month || 0) >= limit) {
      return res.status(429).json({
        error: 'Monthly limit reached',
        code: 'monthly_limit',
        message: `You have used your ${limit} clips this month. Your limit resets on the 1st.`,
        limit,
        used: user.clips_this_month || 0,
        resets_on: new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString(),
      });
    }

    next();
  } catch (err) {
    next();
  }
};
