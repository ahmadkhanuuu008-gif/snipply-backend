const supabase = require('../config/supabase');

// Users whose public.users profile row we have already ensured in this
// process, so we do not upsert on every request.
const ensuredProfiles = new Set();

async function ensureProfile(user) {
  if (!user?.id || ensuredProfiles.has(user.id)) return;
  const { error } = await supabase
    .from('users')
    .upsert(
      { id: user.id, email: user.email || null },
      { onConflict: 'id', ignoreDuplicates: true }
    );
  if (!error) ensuredProfiles.add(user.id);
}

// Sign-up is required: a valid Supabase JWT for a real (non-anonymous)
// account. Guest / anonymous sessions are rejected everywhere this
// middleware is used (clipping, captions, Auto Edit, uploads, processing).
module.exports = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Sign up required',
      code: 'auth_required',
      message: 'Create a free account to use Snipply.',
    });
  }

  const token = authHeader.split(' ')[1];
  const { data: { user }, error } = await supabase.auth.getUser(token);

  if (error || !user) {
    return res.status(401).json({
      error: 'Invalid token',
      code: 'auth_required',
      message: 'Your session expired. Sign in again.',
    });
  }

  if (user.is_anonymous === true) {
    return res.status(401).json({
      error: 'Sign up required',
      code: 'signup_required',
      message: 'Guest access is off. Create a free account to use Snipply.',
    });
  }

  req.user = user;
  ensureProfile(user).catch(() => {});
  next();
};
