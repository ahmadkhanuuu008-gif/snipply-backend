const { Queue } = require('bullmq');
const crypto = require('crypto');

const connection = {
  host: process.env.UPSTASH_REDIS_HOST,
  port: process.env.UPSTASH_REDIS_PORT,
  // ACL users require two-arg AUTH (`AUTH user pass`); absent username => single-arg (default user)
  username: process.env.UPSTASH_REDIS_USERNAME || undefined,
  password: process.env.UPSTASH_REDIS_PASSWORD,
  tls: {}
};

// BullMQ's blocked-wait polling burns ~30K+ Redis commands/day even with zero jobs,
// which exhausts Upstash's 500K/month free quota in ~2 weeks. Redis is only needed
// when running multiple backend instances; default to inline processing unless
// REDIS_ENABLED=true is explicitly set.
let videoQueue = null;
try {
  if (connection.host && connection.password && process.env.REDIS_ENABLED === 'true') {
    videoQueue = new Queue('video-processing', { connection });
  }
} catch (err) {
  console.error('Queue init failed:', err.message);
}

async function addVideoJob(data) {
  // Every job carries its unique job ID + retry counter into the worker.
  if (!data.jobId) data = { ...data, jobId: crypto.randomUUID() };
  if (!Number.isFinite(data.retryCounter)) data = { ...data, retryCounter: 0 };
  if (videoQueue) {
    try {
      return await videoQueue.add('process-video', data, {
        // BullMQ id includes the retry counter so a re-queue of the same
        // job record never collides with the retained previous attempt.
        jobId: `${data.jobId}:${data.retryCounter}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 50,
        removeOnFail: 50
      });
    } catch (err) {
      console.error('[queue] BullMQ add failed, falling back to inline processing:', err.message);
    }
  }
  // Fallback: process directly in-process (free tier safety net)
  const { processVideoJob } = require('../workers/videoWorker');
  processVideoJob(data).catch((err) => console.error('[inline] job failed:', err.message));
  return null;
}

module.exports = { videoQueue, addVideoJob };
