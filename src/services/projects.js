// Project (video row) lifecycle helpers: stale detection for cleanup marking
// and delete protection. Pure functions so they are unit-testable.

const ACTIVE_STATUSES = ['queued', 'processing', 'uploading', 'transcribing',
  'finding_moments', 'cutting_clips', 'adding_captions', 'finishing', 'pending'];

// An active job older than this is assumed dead (worker crashed / redeploy):
// real jobs finish in minutes, the longest renders are well under an hour.
const ACTIVE_STALE_MS = 6 * 60 * 60 * 1000;
// Drafts never processed are marked expired after two weeks.
const DRAFT_STALE_MS = 14 * 24 * 60 * 60 * 1000;

function videoAgeMs(video, now = Date.now()) {
  const stamp = video?.updated_at || video?.created_at;
  const t = stamp ? new Date(stamp).getTime() : NaN;
  return Number.isFinite(t) ? now - t : 0;
}

function isActiveStatus(status) {
  return ACTIVE_STATUSES.includes(status);
}

/** Stale = active job presumed dead, or very old untouched draft. */
function isStaleVideo(video, now = Date.now()) {
  if (!video) return false;
  const age = videoAgeMs(video, now);
  if (isActiveStatus(video.status)) return age > ACTIVE_STALE_MS;
  if (video.status === 'draft') return age > DRAFT_STALE_MS;
  return false;
}

function staleErrorMessage(video) {
  return video?.status === 'draft'
    ? 'This draft expired before processing. Upload the video again to continue.'
    : 'Processing timed out. Please try again.';
}

/** May this project be deleted right now? Active jobs block unless stale. */
function canDeleteVideo(video, now = Date.now()) {
  if (!video) return { ok: false, reason: 'Video not found' };
  if (isActiveStatus(video.status) && !isStaleVideo(video, now)) {
    return { ok: false, reason: 'This video is still processing. Wait for it to finish before deleting.' };
  }
  return { ok: true };
}

/**
 * Storage keys safe to delete with a project: its clip files + its own
 * upload, minus anything still referenced elsewhere (a library clip reused
 * as another project's source must survive) and minus a reused source clip
 * file (settings.sourceClipId / file_key under clips/).
 */
function deletableStorageKeys(video, clips, referencedKeys = new Set()) {
  const keys = new Set();
  for (const clip of clips || []) {
    if (clip?.file_key) keys.add(clip.file_key);
  }
  const sourceKey = video?.file_key;
  const reusesLibraryClip = Boolean(video?.settings?.sourceClipId)
    || (typeof sourceKey === 'string' && sourceKey.startsWith('clips/'));
  if (sourceKey && !reusesLibraryClip && !String(sourceKey).startsWith('youtube/')) {
    keys.add(sourceKey);
  }
  for (const key of [...keys]) {
    if (referencedKeys.has(key)) keys.delete(key);
  }
  return [...keys];
}

module.exports = {
  ACTIVE_STATUSES, ACTIVE_STALE_MS, DRAFT_STALE_MS,
  isActiveStatus, isStaleVideo, staleErrorMessage, canDeleteVideo, deletableStorageKeys,
};
