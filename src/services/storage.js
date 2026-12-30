const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const https = require('https');
const { once } = require('events');

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = 'snipply-videos';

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
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(fileKey, ttlSeconds);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}

async function uploadFile(fileKey, fileBuffer, contentType) {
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
  deleteFile
};
