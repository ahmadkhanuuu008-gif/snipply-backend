const { createClient } = require('@supabase/supabase-js');
const { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectsCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl: s3GetSignedUrl } = require('@aws-sdk/s3-request-presigner');
const fs = require('fs');
const https = require('https');
const { once } = require('events');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = 'snipply-videos';

// Cloudflare R2 (optional, alongside Supabase): Ahmad pastes these himself
// in Railway variables, never in chat. When all are set, new uploads go to
// R2 (10GB free, no 50MB object cap, free egress); reads check R2 first and
// fall back to Supabase so older videos keep working. When unset, Supabase
// is used exactly as before. Do not pay/activate R2 from code.
const R2 = {
  accountId: process.env.R2_ACCOUNT_ID || '',
  accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
  bucket: process.env.R2_BUCKET || 'snipply-videos',
  endpoint: process.env.R2_ENDPOINT || '',
};
const r2Configured = () => !!(R2.accessKeyId && R2.secretAccessKey && R2.bucket && (R2.accountId || R2.endpoint));
let _r2 = null;
function r2Client() {
  if (!_r2) _r2 = new S3Client({
    region: 'auto',
    endpoint: R2.endpoint || `https://${R2.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2.accessKeyId, secretAccessKey: R2.secretAccessKey },
  });
  return _r2;
}
function storageSummary() {
  return {
    primary: r2Configured() ? 'cloudflare-r2' : 'supabase',
    providers: {
      supabase: { configured: !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY), bucket: BUCKET },
      cloudflare_r2: { configured: r2Configured(), bucket: r2Configured() ? R2.bucket : null,
        env_needed: r2Configured() ? [] : ['R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET'] },
    },
    fallback: 'supabase',
  };
}
async function r2Exists(fileKey) {
  if (!r2Configured()) return false;
  try { await r2Client().send(new HeadObjectCommand({ Bucket: R2.bucket, Key: fileKey })); return true; }
  catch { return false; }
}
function streamLength(body) {
  if (Buffer.isBuffer(body)) return body.length;
  if (body && body.path) { try {
    const size = fs.statSync(body.path).size;
    const start = body.start || 0; const end = body.end != null ? body.end : size - 1;
    return end - start + 1;
  } catch {} }
  return undefined;
}

// Supabase Storage hard-caps a single object at 50MB on this project.
// Verified 2026-12-30: 50MB -> 200, 51MB -> 413 EntityTooLarge on BOTH the
// direct object API and TUS resumable creation; the bucket has no
// file_size_limit set and the API refuses to raise it above 50MB. Anything
// larger is split into part objects plus a manifest and reassembled on
// download, so uploads keep working up to the advertised 400MB.
const MAX_OBJECT_BYTES = 48 * 1024 * 1024;
const MANIFEST_SUFFIX = '.manifest.json';

const partName = (fileKey, i) => `${fileKey}.part${String(i).padStart(3, '0')}`;

async function getPresignedUploadUrl(fileKey, contentType) {
  if (r2Configured()) {
    return s3GetSignedUrl(r2Client(), new PutObjectCommand({ Bucket: R2.bucket, Key: fileKey, ContentType: contentType }), { expiresIn: 3600 });
  }
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUploadUrl(fileKey);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

async function getPresignedDownloadUrl(fileKey) {
  return getSignedUrl(fileKey, 3600);
}

async function getSignedUrl(fileKey, ttlSeconds = 3600) {
  if (await r2Exists(fileKey)) {
    return s3GetSignedUrl(r2Client(), new GetObjectCommand({ Bucket: R2.bucket, Key: fileKey }), { expiresIn: ttlSeconds });
  }
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(fileKey, ttlSeconds);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

async function uploadFile(fileKey, fileBuffer, contentType) {
  if (r2Configured()) {
    await r2Client().send(new PutObjectCommand({ Bucket: R2.bucket, Key: fileKey, Body: fileBuffer, ContentType: contentType, ContentLength: streamLength(fileBuffer) }));
    return fileKey;
  }
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(fileKey, fileBuffer, {
      contentType,
      upsert: true
    });
  if (error) throw new Error(error.message);
  return fileKey;
}

// Read the split-upload manifest for a key, or null when the object was
// stored as a single object (or not at all).
async function getManifest(fileKey) {
  try {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .download(fileKey + MANIFEST_SUFFIX);
    if (error || !data) return null;
    const parsed = JSON.parse(await data.text());
    return parsed && Number.isFinite(parsed.parts) && parsed.parts > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function removeKeys(keys) {
  if (!keys.length) return;
  const { error } = await supabase.storage.from(BUCKET).remove(keys);
  if (error) throw new Error(error.message);
}

// Drop any split parts left over from a previous attempt at the same key, so
// a retry never mixes old and new part counts.
async function clearStoredFile(fileKey) {
  const prev = await getManifest(fileKey);
  const keys = [fileKey + MANIFEST_SUFFIX];
  if (prev) for (let i = 0; i < prev.parts; i++) keys.push(partName(fileKey, i));
  await removeKeys(keys);
}

// Store a local file in storage, splitting it across part objects when it is
// larger than Supabase's per-object cap. Streams from disk so a 400MB upload
// never has to be held in the heap.
async function uploadVideoFile(filePath, fileKey, contentType = 'video/mp4') {
  const size = fs.statSync(filePath).size;
  if (r2Configured()) {
    try {
      await r2Client().send(new PutObjectCommand({ Bucket: R2.bucket, Key: fileKey, Body: fs.createReadStream(filePath), ContentType: contentType, ContentLength: size }));
      return { parts: 0, size, provider: 'cloudflare-r2' };
    } catch (e) { console.error('[storage] R2 upload failed, falling back to Supabase:', e.message); }
  }
  await clearStoredFile(fileKey);

  if (size <= MAX_OBJECT_BYTES) {
    await uploadFile(fileKey, fs.createReadStream(filePath), contentType);
    return { parts: 0, size };
  }

  const parts = Math.ceil(size / MAX_OBJECT_BYTES);
  for (let i = 0; i < parts; i++) {
    const start = i * MAX_OBJECT_BYTES;
    const end = Math.min(size, start + MAX_OBJECT_BYTES) - 1;
    await uploadFile(partName(fileKey, i), fs.createReadStream(filePath, { start, end }), contentType);
  }
  await uploadFile(
    fileKey + MANIFEST_SUFFIX,
    Buffer.from(JSON.stringify({ parts, size })),
    'application/json'
  );
  return { parts, size };
}

// Follow redirects (signed URLs redirect to the CDN) and stream to disk.
function downloadUrlToFile(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    const req = https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadUrlToFile(res.headers.location, dest, redirects + 1)
          .then(resolve, reject);
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', reject);
    });
    req.on('error', reject);
  });
}

// Download a stored video to disk, reassembling split parts when present.
async function downloadVideoFile(fileKey, destPath) {
  if (await r2Exists(fileKey)) {
    await downloadUrlToFile(await getSignedUrl(fileKey), destPath);
    return { parts: 0, size: fs.statSync(destPath).size, provider: 'cloudflare-r2' };
  }
  const manifest = await getManifest(fileKey);
  if (!manifest) {
    await downloadUrlToFile(await getPresignedDownloadUrl(fileKey), destPath);
    return { parts: 0, size: fs.statSync(destPath).size };
  }

  const ws = fs.createWriteStream(destPath);
  try {
    for (let i = 0; i < manifest.parts; i++) {
      const url = await getPresignedDownloadUrl(partName(fileKey, i));
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`Storage download failed (HTTP ${resp.status}) for part ${i + 1}/${manifest.parts}`);
      }
      for await (const chunk of resp.body) {
        if (!ws.write(chunk)) await once(ws, 'drain');
      }
    }
    await new Promise((resolve, reject) => {
      ws.once('error', reject);
      ws.end(resolve);
    });
  } catch (err) {
    ws.destroy();
    throw err;
  }
  return { parts: manifest.parts, size: fs.statSync(destPath).size };
}

// Where a stored video can be played from: a signed URL for single-object
// uploads, or null when the object is split (there is no single object to
// sign) — callers should fall back to their own local copy / no preview.
async function getVideoSourceUrl(fileKey) {
  if (await getManifest(fileKey)) return null;
  try {
    return await getSignedUrl(fileKey);
  } catch {
    return null;
  }
}

async function deleteFile(fileKey) {
  if (r2Configured()) {
    try { await r2Client().send(new DeleteObjectsCommand({ Bucket: R2.bucket, Delete: { Objects: [{ Key: fileKey }, { Key: fileKey + MANIFEST_SUFFIX }] } })); } catch {}
  }
  const manifest = await getManifest(fileKey);
  const keys = [fileKey, fileKey + MANIFEST_SUFFIX];
  if (manifest) for (let i = 0; i < manifest.parts; i++) keys.push(partName(fileKey, i));
  await removeKeys(keys);
}

module.exports = {
  getPresignedUploadUrl,
  getPresignedDownloadUrl,
  getSignedUrl,
  getVideoSourceUrl,
  uploadFile,
  uploadVideoFile,
  downloadVideoFile,
  getManifest,
  deleteFile,
  storageSummary,
  r2Configured
};
