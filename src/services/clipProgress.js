// Percentage of pipeline stages completed, based on persisted worker status.
const stages = [
  { key: 'uploading', label: 'Preparing video' },
  { key: 'transcribing', label: 'Transcribing audio' },
  { key: 'finding_moments', label: 'Finding moments' },
  { key: 'cutting_clips', label: 'Cutting clips' },
  { key: 'adding_captions', label: 'Finishing and saving clips' },
];

function clipProgress(status) {
  if (status === 'failed') return { percent: null, step: 'Processing failed', completedSteps: null, totalSteps: stages.length };
  const index = status === 'completed' ? stages.length : status === 'finishing' ? 4 : stages.findIndex(s => s.key === status);
  const completedSteps = Math.max(0, index);
  return {
    percent: Math.round(completedSteps / stages.length * 100),
    step: status === 'completed' ? 'Complete' : stages[index]?.label || 'Waiting in queue',
    completedSteps,
    totalSteps: stages.length,
  };
}

module.exports = { clipProgress, stages };
