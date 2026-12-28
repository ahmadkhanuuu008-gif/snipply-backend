// Real progress reporting for the processing pipeline.
//
// Statuses (in pipeline order) map to weighted percent bands; inside a stage
// the worker reports fractional progress (per-clip loops), so the dashboard
// sees a number that actually moves instead of jumping between steps.
//
//   queued → uploading → transcribing → finding_moments → cutting_clips
//          → reframing → adding_captions → applying_look → completed | failed

const STAGES = [
  { key: 'queued', from: 0, to: 0, label: 'Waiting in queue' },
  { key: 'uploading', from: 0, to: 8, label: 'Downloading video' },
  { key: 'transcribing', from: 8, to: 28, label: 'Transcribing audio' },
  { key: 'finding_moments', from: 28, to: 42, label: 'Finding viral moments' },
  { key: 'cutting_clips', from: 42, to: 62, label: 'Cutting clips' },
  { key: 'reframing', from: 62, to: 72, label: 'Reframing to your layout' },
  { key: 'adding_captions', from: 72, to: 88, label: 'Adding captions' },
  { key: 'applying_look', from: 88, to: 99, label: 'Applying look & finishing' },
  { key: 'completed', from: 100, to: 100, label: 'Complete' },
  { key: 'failed', from: null, to: null, label: 'Processing failed' },
];

const STAGE_MAP = Object.fromEntries(STAGES.map((s) => [s.key, s]));

const ACTIVE_STATUSES = [
  'queued', 'processing', 'uploading', 'transcribing', 'finding_moments',
  'cutting_clips', 'reframing', 'adding_captions', 'applying_look',
];

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// Percent for a stage at a given fraction through it (0..1)
function percentFor(stageKey, fraction = 0) {
  const st = STAGE_MAP[stageKey];
  if (!st || st.from === null) return stageKey === 'completed' ? 100 : null;
  if (stageKey === 'completed') return 100;
  const f = clamp(Number(fraction) || 0, 0, 1);
  return Math.min(99, Math.round(st.from + (st.to - st.from) * f));
}

/**
 * Creates a reporter that writes {status, progress} to the videos row.
 * Writes are throttled: only when the integer percent changes (or the stage
 * changes), and always flushed on stage transitions so status stays honest.
 */
function createProgressReporter(supabase, videoId, logger = console) {
  let lastStage = null;
  let lastPercent = -1;
  let failed = false;

  async function write(stageKey, percent) {
    try {
      await supabase.from('videos')
        .update({ status: stageKey, progress: percent })
        .eq('id', videoId);
    } catch (err) {
      logger.log(`[progress] write failed (${stageKey}): ${err.message}`);
    }
  }

  return {
    /** Enter a stage (fraction defaults to 0). Always writes. */
    async stage(stageKey, fraction = 0) {
      const percent = percentFor(stageKey, fraction);
      if (percent === null) return;
      lastStage = stageKey;
      lastPercent = percent;
      await write(stageKey, percent);
    },

    /** Update fractional progress inside the current stage. Throttled. */
    async fraction(fraction) {
      if (!lastStage || failed) return;
      const percent = percentFor(lastStage, fraction);
      if (percent === null || percent === lastPercent) return;
      lastPercent = percent;
      await write(lastStage, percent);
    },

    /** Convenience for per-item loops: i / total inside a stage. */
    async item(i, total) {
      if (!total || total <= 0) return;
      await this.fraction((i + 1) / total);
    },

    get currentStage() { return lastStage; },
    get percent() { return lastPercent; },
  };
}

module.exports = { STAGES, STAGE_MAP, ACTIVE_STATUSES, percentFor, createProgressReporter };
