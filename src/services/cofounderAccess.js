// Who may VIEW co-founder analytics. Owners = Ahmad. Co-founders =
// friend co-founder emails in ANALYTICS_COFOUNDER_EMAILS env
// (comma-separated; legacy ANALYTICS_VIEWER_EMAILS still read so Faizan
// keeps access until Railway env is renamed).
// Co-founder here is view-only: no admin replies, no writes, no delete,
// no access changes.
const OWNER_EMAILS = ['snipplytools@gmail.com', 'quantumbytexyz@gmail.com'];

function cofounderEmails(env = process.env) {
  const raw = [env.ANALYTICS_COFOUNDER_EMAILS, env.ANALYTICS_VIEWER_EMAILS, env.ADMIN_VIEWER_EMAILS]
    .filter(Boolean).join(',');
  return [...new Set(String(raw).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
}

function roleFor(email, env = process.env) {
  const e = String(email || '').toLowerCase();
  if (OWNER_EMAILS.includes(e)) return 'owner';
  if (cofounderEmails(env).includes(e)) return 'co-founder';
  return null;
}

// Deleting a signed co-founder letter is Ahmad-owner only. A co-founder
// (Faizan) can see/sign, never delete — not even his own letter.
function canDeleteSignedLetter(email, env = process.env) {
  return roleFor(email, env) === 'owner';
}

// Full access list — OWNER EYES ONLY. Callers must only include this in
// a response when roleFor(email) === 'owner'; a co-founder must never
// receive who else has access, and there is no endpoint to change access.
function accessList(env = process.env) {
  const people = OWNER_EMAILS.map((email) => ({ email, role: 'owner' }));
  for (const email of cofounderEmails(env)) {
    if (!people.some((x) => x.email === email)) people.push({ email, role: 'co-founder' });
  }
  return people;
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return 'user';
  return `${(name || 'u').slice(0, 2)}***@${domain}`;
}

module.exports = { OWNER_EMAILS, cofounderEmails, viewerEmails: cofounderEmails, roleFor, canDeleteSignedLetter, accessList, maskEmail };
