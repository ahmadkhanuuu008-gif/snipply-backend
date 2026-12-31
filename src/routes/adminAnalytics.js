// Co-founder analytics — READ-ONLY. Separate from the public site:
// no navigation links to it, and this router exposes a single GET.
// Ahmad (owner emails) sees full data. A co-founder friend added via
// ANALYTICS_VIEWER_EMAILS (comma-separated, Railway env) sees the same
// page view-only with user emails masked and no admin actions anywhere:
// there is deliberately no POST/PUT/DELETE in this file, and viewer
// emails are NOT added to any admin list (feature-request replies etc.
// stay owner-only).
const router = require('express').Router();
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');

const { roleFor, maskEmail } = require('../services/cofounderAccess');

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

router.get('/', auth, async (req, res) => {
  const role = roleFor(req.user?.email);
  if (!role) return res.status(403).json({ error: 'This page is private.' });
  const owner = role === 'owner';
  const now = Date.now();
  const liveSince = new Date(now - 15 * 60 * 1000).toISOString();
  const daySince = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const [users, videos, clips, requests, liveVideos, dayVideos] = await Promise.all([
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
  res.json({
    role,
    view_only: true,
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

module.exports = router;
