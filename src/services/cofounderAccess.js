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

// Full access list — OWNER EYES ONLY. Callers must only include this in
// a response when roleFor(email) === 'owner'; a viewer must never receive
// who else has access, and there is no endpoint to change access.
function accessList(env = process.env) {
  const people = OWNER_EMAILS.map((email) => ({ email, role: 'owner' }));
  for (const email of viewerEmails(env)) {
    if (!people.some((x) => x.email === email)) people.push({ email, role: 'viewer' });
  }
  return people;
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return 'user';
  return `${(name || 'u').slice(0, 2)}***@${domain}`;
}

module.exports = { OWNER_EMAILS, viewerEmails, roleFor, canDeleteSignedLetter, accessList, maskEmail };
