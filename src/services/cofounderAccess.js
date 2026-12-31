// Who may VIEW co-founder analytics. Owners = Ahmad. Viewers = friend
// co-founder emails in ANALYTICS_VIEWER_EMAILS env (comma-separated).
// Viewer here grants nothing else: no admin replies, no writes.
const OWNER_EMAILS = ['snipplytools@gmail.com', 'quantumbytexyz@gmail.com'];

function viewerEmails(env = process.env) {
  return String(env.ANALYTICS_VIEWER_EMAILS || env.ADMIN_VIEWER_EMAILS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function roleFor(email, env = process.env) {
  const e = String(email || '').toLowerCase();
  if (OWNER_EMAILS.includes(e)) return 'owner';
  if (viewerEmails(env).includes(e)) return 'viewer';
  return null;
}

// Deleting a signed co-founder letter is Ahmad-owner only. A viewer
// (Faizan) can see/sign, never delete — not even his own letter.
function canDeleteSignedLetter(email, env = process.env) {
  return roleFor(email, env) === 'owner';
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return 'user';
  return `${(name || 'u').slice(0, 2)}***@${domain}`;
}

module.exports = { OWNER_EMAILS, viewerEmails, roleFor, canDeleteSignedLetter, maskEmail };
