// Co-founder analytics + Policies. Separate from the public site.
// Ahmad (owner) sees full data. Co-founder viewer (ANALYTICS_VIEWER_EMAILS)
// is view-only, masked emails, no admin rights anywhere. Writes: signing
// the co-founder letter (own record) and owner-only signed-letter delete.
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');

const { roleFor, canDeleteSignedLetter, accessList, maskEmail } = require('../services/cofounderAccess');

// One bad/missing table must not blank the whole page.
async function safe(promise, fallback) {
  try {
    const { data, error, count } = await promise;
    if (error) return fallback;
    return { data: data ?? [], count: count ?? null };
  } catch {
    return fallback;
  }
}

const EMPTY = { data: [], count: null };

const COFOUNDER_LETTER = [
  'Snipply Co-founder Letter',
  '',
  'I agree to join Snipply as co-founder with Ahmad.',
  'My access is view-only analytics and Policies. I have no admin rights.',
  'I will not change, delete, reply to, or share Snipply user data, feature requests, or private analytics with anyone.',
  'Ahmad is the owner and final decision maker for Snipply. Any ownership percentage is only as separately agreed in writing.',
  'By signing below and pressing Verify, I confirm I read and agree to this letter.',
].join('\n');

router.get('/', auth, async (req, res) => {
  const role = roleFor(req.user?.email);
  if (!role) return res.status(403).json({ error: 'This page is private.' });
  const owner = role === 'owner';
  const now = Date.now();
  const liveSince = new Date(now - 15 * 60 * 1000).toISOString();
  const daySince = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const [users, videos, clips, requests, liveVideos, dayVideos, signedLetters] = await Promise.all([
    safe(supabase.from('users')
      .select('id,email,credits_used,credits_limit,clips_this_month,last_reset,created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).limit(100), EMPTY),
    safe(supabase.from('videos')
      .select('id,user_id,original_name,status,clips_count,created_at,updated_at', { count: 'exact' })
      .order('created_at', { ascending: false }).limit(50), EMPTY),
    safe(supabase.from('clips').select('id,created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).limit(1), EMPTY),
    safe(supabase.from('feature_requests')
      .select('id,author_name,author_email,title,details,status,admin_reply,created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).limit(100), EMPTY),
    safe(supabase.from('videos')
      .select('id,user_id,original_name,status,created_at,updated_at')
      .gte('created_at', liveSince).order('created_at', { ascending: false }).limit(50), EMPTY),
    safe(supabase.from('videos').select('id', { count: 'exact', head: true })
      .gte('created_at', daySince), EMPTY),
    safe(supabase.from('cofounder_signed_letters')
      .select('id,email,name,signed_at').order('signed_at', { ascending: false }).limit(20), EMPTY),
  ]);

  // users.created_at may not exist on older rows/schema — retry without it.
  let userRows = users.data;
  let userCount = users.count;
  if (!userRows.length && userCount === null) {
    const retry = await safe(supabase.from('users')
      .select('id,email,credits_used,credits_limit,clips_this_month,last_reset', { count: 'exact' })
      .limit(100), EMPTY);
    userRows = retry.data; userCount = retry.count;
  }

  const emailById = new Map(userRows.map((u) => [u.id, u.email]));
  const showEmail = (email) => (owner ? email || null : maskEmail(email));

  const activeStatuses = ['pending', 'processing', 'uploading', 'queued', 'running'];
  const live = liveVideos.data;
  const liveUserIds = [...new Set(live.map((v) => v.user_id).filter(Boolean))];

  // Notifications = derived feed (no notifications table): newest first.
  const notifications = [
    ...signedLetters.data.map((s) => ({
      type: 'signed_letter', at: s.signed_at,
      text: `ALERT: Co-founder letter signed by ${s.name || ''} (${showEmail(s.email)})`,
    })),
    ...requests.data.slice(0, 20).map((r) => ({
      type: 'feature_request', at: r.created_at,
      text: `Feature request / bug: ${String(r.title || r.details || '').slice(0, 120)}`,
    })),
    ...userRows.filter((u) => u.created_at).slice(0, 20).map((u) => ({
      type: 'new_user', at: u.created_at,
      text: `New user joined: ${showEmail(u.email)}`,
    })),
    ...videos.data.slice(0, 20).map((v) => ({
      type: 'video', at: v.created_at,
      text: `Video ${v.status || ''}: ${String(v.original_name || 'Untitled').slice(0, 80)} (${showEmail(emailById.get(v.user_id))})`,
    })),
  ].filter((n) => n.at).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 40);

  const byStatus = {};
  for (const r of requests.data) byStatus[r.status || 'under_review'] = (byStatus[r.status || 'under_review'] || 0) + 1;

  res.set('Cache-Control', 'no-store');
  const accessPeople = owner ? accessList() : null;
  res.json({
    role,
    view_only: true,
    // Ahmad owner only: who/how many have analytics access. The field is
    // omitted entirely for a viewer (Faizan) — not just hidden in the UI.
    ...(owner ? { access: { count: accessPeople.length, people: accessPeople } } : {}),
    generated_at: new Date(now).toISOString(),
    totals: {
      users: userCount ?? userRows.length,
      videos: videos.count ?? videos.data.length,
      clips: clips.count ?? 0,
      feature_requests: requests.count ?? requests.data.length,
      videos_last_24h: dayVideos.count ?? 0,
      credits_used_shown_users: userRows.reduce((s, u) => s + (u.credits_used || 0), 0),
      feature_requests_by_status: byStatus,
    },
    live: {
      window_minutes: 15,
      active_users: liveUserIds.length,
      jobs_last_15m: live.length,
      processing_now: live.filter((v) => activeStatuses.includes(String(v.status || '').toLowerCase())).length,
      activity: live.map((v) => ({
        at: v.created_at, status: v.status,
        title: String(v.original_name || 'Untitled').slice(0, 80),
        user: showEmail(emailById.get(v.user_id)),
      })),
    },
    users: userRows.map((u) => ({
      email: showEmail(u.email),
      credits_used: u.credits_used ?? 0,
      credits_limit: u.credits_limit ?? null,
      clips_this_month: u.clips_this_month ?? 0,
      joined_at: u.created_at ?? null,
    })),
    notifications,
    feature_requests: requests.data.map((r) => ({
      id: r.id, author_name: r.author_name,
      author_email: owner ? r.author_email ?? null : maskEmail(r.author_email),
      title: r.title, details: r.details, status: r.status,
      admin_reply: r.admin_reply, created_at: r.created_at,
    })),
  });
});

// Policies: co-founder letter + signature. Only owner/viewer.
router.get('/policies', auth, async (req, res) => {
  const role = roleFor(req.user?.email);
  if (!role) return res.status(403).json({ error: 'This page is private.' });
  const signed = await safe(supabase.from('cofounder_signed_letters')
    .select('id,email,name,letter,signature,signed_at')
    .order('signed_at', { ascending: false }).limit(20), EMPTY);
  res.set('Cache-Control', 'no-store');
  res.json({ role, letter: COFOUNDER_LETTER, signed_letters: signed.data });
});

async function notifyAhmad(record) {
  // Email Ahmad if a Brevo API key is configured in Railway; the saved
  // record + Analytics ALERT notification always happen regardless.
  const key = process.env.BREVO_API_KEY;
  if (!key) return 'record_only_no_mail_key';
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: { name: 'Snipply', email: 'snipplytools@gmail.com' },
        to: [{ email: 'snipplytools@gmail.com' }],
        subject: 'ALERT: Snipply co-founder letter signed',
        textContent: `Co-founder letter signed by ${record.name || ''} (${record.email}) at ${record.signed_at}. View it in Policies: https://snipply-cofounder-analytics.vercel.app/`,
      }),
    });
    return r.ok ? 'email_sent' : `email_failed_${r.status}`;
  } catch { return 'email_failed'; }
}

router.post('/policies/sign', express.json({ limit: '1mb' }), auth, async (req, res) => {
  const role = roleFor(req.user?.email);
  if (!role) return res.status(403).json({ error: 'This page is private.' });
  const name = String(req.body?.name || '').trim().slice(0, 100);
  const signature = String(req.body?.signature || '');
  if (!name) return res.status(400).json({ error: 'Write your full name first.' });
  if (!signature.startsWith('data:image/png;base64,') || signature.length < 2000 || signature.length > 900000) {
    return res.status(400).json({ error: 'Please sign in the signature pad first.' });
  }
  const { data, error } = await supabase.from('cofounder_signed_letters')
    .insert({ email: String(req.user.email).toLowerCase(), name, letter: COFOUNDER_LETTER, signature })
    .select('id,email,name,letter,signature,signed_at').single();
  if (error) return res.status(500).json({ error: 'Could not save signed letter. Try again.' });
  const notify = await notifyAhmad(data);
  res.json({ ok: true, signed_letter: data, notify });
});

// Delete a signed letter: Ahmad (owner) ONLY. Viewer/co-founder and
// everyone else are blocked server-side, even if they call the API
// directly — hiding the button in the UI is not the protection.
router.delete('/policies/signed/:id', auth, async (req, res) => {
  if (!canDeleteSignedLetter(req.user?.email)) {
    return res.status(403).json({ error: 'Only Ahmad can delete signed letters.' });
  }
  const id = String(req.params.id || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid signed letter id.' });
  }
  const { data, error } = await supabase.from('cofounder_signed_letters')
    .delete().eq('id', id).select('id').maybeSingle();
  if (error) return res.status(500).json({ error: 'Could not delete signed letter. Try again.' });
  if (!data) return res.status(404).json({ error: 'Signed letter not found.' });
  res.json({ ok: true, deleted_id: data.id });
});

module.exports = router;
module.exports.COFOUNDER_LETTER = COFOUNDER_LETTER;
