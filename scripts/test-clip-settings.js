// Local test suite for the clip-settings pipeline (no Supabase needed).
// Proves: settings validation, progress percents, upload sniffing, every
// look/effect filter accepted by ffmpeg, and an end-to-end render with
// captions + signature + music + end card at the chosen aspect/size.
//
// Run: node scripts/test-clip-settings.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log(`  PASS ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
};

async function main() {
  const { validateSettings, defaultSettings, LANGUAGES, LOOKS, CAPTION_STYLES, ASPECT_RATIOS, EXPORT_SIZES } = require(path.join(ROOT, 'src/services/settingsSchema'));
  const { percentFor, STAGES, ACTIVE_STATUSES } = require(path.join(ROOT, 'src/services/progress'));
  const { validateAsset, validateVideoMeta, sniff } = require(path.join(ROOT, 'src/services/uploadValidation'));
  const { lookFilters, effectFilters } = require(path.join(ROOT, 'src/services/look'));
  const { getAspectDimensions, getVideoInfo, cutSegment, makeClip, getVideoDuration } = require(path.join(ROOT, 'src/services/ffmpeg'));
  const { buildReframeChain, targetCropSize } = require(path.join(ROOT, 'src/services/reframe'));
  const { buildAssFile } = require(path.join(ROOT, 'src/services/captions'));
  const { renderFinal, appendEndCard, hasAudio } = require(path.join(ROOT, 'src/services/extras'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-test-'));

  // ── 1. Settings schema ─────────────────────────────────────────────────────
  console.log('\n[1] settingsSchema');
  {
    const d = validateSettings({});
    ok(d.ok, 'empty settings validate');
    ok(d.settings.aspectRatio === '9:16', 'default aspect 9:16');
    ok(d.settings.exportSize === '1080', 'default export 1080');
    ok(d.settings.lookStrength === 50, 'default lookStrength 50');
    ok(d.settings.followFace === true, 'default followFace true');
    ok(d.settings.captionsEnabled === true, 'default captions on');

    const all = validateSettings({
      aspectRatio: '4:5', clipLength: '60', clipCount: '10',
      spokenLanguage: 'es', writtenLanguage: 'fr',
      signature: { mode: 'text', text: '@snipply' },
      musicEnabled: true, music: { type: 'music', fileKey: 'assets/x/music.m4a', contentType: 'audio/mp4' }, musicVolume: 45,
      muteVideo: true,
      captionsEnabled: true, captionStyle: 'Neon', captionSize: 55, captionOpacity: 80, captionShadow: 30,
      captionX: 0.5, captionY: 0.7, captionBackground: 'word', captionEffect: 'glitter',
      textColor: '#ffe100', highlightColor: '#00e5ff', font: 'Poppins',
      look: 'vintage_film', lookStrength: 80, sharpen: 40, vintage: 25, filmGrain: 30, glow: 20, vignette: 35,
      endCard: { type: 'endcard_image', fileKey: 'assets/x/card.png', contentType: 'image/png' },
      exportSize: '720', saveBrandKit: true,
    });
    ok(all.ok, `full settings validate${all.ok ? '' : ' → ' + all.errors.join('; ')}`);
    if (all.ok) {
      const s = all.settings;
      ok(s.aspectRatio === '4:5' && s.exportSize === '720', 'aspect/export applied');
      ok(s.writtenLanguage === 'fr' && s.spokenLanguage === 'es', 'languages applied');
      ok(s.signature.mode === 'text' && s.signature.text === '@snipply', 'signature applied');
      ok(s.music && s.music.volume === 45 && s.muteVideo === true, 'music volume + mute applied');
      ok(s.captionBackground === 'word' && s.captionEffect === 'glitter', 'caption bg/effect applied');
      ok(s.look === 'vintage_film' && s.lookStrength === 80 && s.vignette === 35, 'look block applied');
      ok(s.endCard && s.endCard.type === 'endcard_image', 'end card applied');
      ok(s.saveBrandKit === true, 'saveBrandKit applied');
    }

    ok(validateSettings({ aspectRatio: '7:3' }).ok === false, 'bad aspect rejected');
    ok(validateSettings({ clipLength: '45' }).ok === false, 'bad clipLength rejected');
    ok(validateSettings({ captionX: 1.5 }).ok === false, 'captionX > 1 rejected');
    ok(validateSettings({ writtenLanguage: 'xx' }).ok === false, 'unknown writtenLanguage rejected');
    ok(validateSettings({ look: 'neon_nights' }).ok === false, 'unknown look rejected');
    const clamp = validateSettings({ captionSize: 500, lookStrength: -10, filmGrain: 999 });
    ok(clamp.ok && clamp.settings.captionSize === 100 && clamp.settings.lookStrength === 0 && clamp.settings.filmGrain === 100, 'values clamp into range');
    ok(LANGUAGES.length >= 40, `language list (${LANGUAGES.length})`);
    ok(LOOKS.length === 10 && CAPTION_STYLES.length === 9 && ASPECT_RATIOS.length === 6 && EXPORT_SIZES.length === 4, 'enum coverage: 10 looks / 9 styles / 6 ratios / 4 sizes');
    ok(typeof defaultSettings().aspectRatio === 'string', 'defaultSettings works');
  }

  // ── 2. Progress percents ───────────────────────────────────────────────────
  console.log('\n[2] progress');
  {
    const required = ['uploading', 'transcribing', 'finding_moments', 'cutting_clips', 'reframing', 'adding_captions', 'applying_look', 'completed', 'failed'];
    ok(required.every((s) => STAGES.find((x) => x.key === s)), 'all 9 required statuses exist');
    ok(percentFor('uploading', 0) === 0 && percentFor('uploading', 1) === 8, 'uploading band 0→8');
    ok(percentFor('completed') === 100 && percentFor('failed') === null, 'completed=100, failed=null');
    let prev = -1;
    let mono = true;
    for (const st of STAGES.filter((s) => s.from !== null)) {
      const p = percentFor(st.key, 1);
      if (p < prev) mono = false;
      prev = Math.max(prev, percentFor(st.key, 0));
    }
    ok(mono, 'stage percents are monotonic');
    ok(ACTIVE_STATUSES.includes('reframing') && ACTIVE_STATUSES.includes('applying_look'), 'new statuses active');
  }

  // ── 3. Upload validation ───────────────────────────────────────────────────
  console.log('\n[3] uploadValidation');
  {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64)]);
    const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(64)]);
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(64)]);
    const junk = Buffer.from('<script>alert(1)</script>'.repeat(8));

    ok(sniff(png)?.ext === 'png' && sniff(jpg)?.ext === 'jpg' && sniff(mp3)?.ext === 'mp3' && sniff(mp4)?.ext === 'mp4' && sniff(wav)?.ext === 'wav', 'magic bytes sniffed');
    ok(sniff(junk) === null, 'junk not recognized');
    ok(validateAsset('logo', png, { filename: 'logo.png' }).ok, 'png logo accepted');
    ok(validateAsset('logo', mp4, { filename: 'logo.png' }).ok === false, 'mp4 as logo rejected');
    ok(validateAsset('logo', jpg, { filename: 'evil.png' }).ok === false, 'extension/content mismatch rejected');
    ok(validateAsset('music', mp3, { filename: 'track.mp3' }).ok, 'mp3 music accepted');
    ok(validateAsset('music', png, { filename: 'x.mp3' }).ok === false, 'png as music rejected');
    ok(validateAsset('endcard_image', png, { filename: 'c.png' }).ok, 'png endcard accepted');
    ok(validateAsset('logo', Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)]), { filename: 'big.png' }).ok === false, 'oversize logo rejected (2MB cap)');
    ok(validateVideoMeta({ filename: 'v.mp4', contentType: 'video/mp4', fileSize: 1000 }).ok, 'video meta ok');
    ok(validateVideoMeta({ filename: 'v.mp4', contentType: 'video/mp4', fileSize: 500 * 1024 * 1024 }).ok === false, '400MB cap enforced');
    ok(validateVideoMeta({ filename: 'v.avi', contentType: 'video/mp4', fileSize: 1000 }).ok === false, 'bad video extension rejected');
  }

  // ── 4. Look/effect filters accepted by real ffmpeg ────────────────────────
  console.log('\n[4] look filters (real ffmpeg)');
  {
    const probe = path.join(tmp, 'probe.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc2=duration=1:size=320x240:rate=15', '-c:v', 'libx264', '-preset', 'ultrafast', probe], { stdio: 'pipe' });
    let allOk = true;
    for (const look of LOOKS) {
      const chain = [...lookFilters(look, 60), ...effectFilters({ sharpen: 30, vintage: 20, filmGrain: 25, glow: 30, vignette: 40 }).linear];
      const out = path.join(tmp, `look-${look.replace(/:/g, '')}.mp4`);
      try {
        execFileSync('ffmpeg', ['-hide_banner', '-y', '-i', probe, '-vf', chain.join(','), '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', out], { stdio: 'pipe' });
        if (!fs.existsSync(out)) allOk = false;
      } catch (err) {
        allOk = false;
        console.log(`    look "${look}" FAILED: ${String(err.stderr || err.message).slice(-300)}`);
      }
    }
    ok(allOk, `all ${LOOKS.length} looks + effect sliders render through ffmpeg`);

    // glow block (split/blend) via filter_complex — the branching path
    const glowOut = path.join(tmp, 'glow.mp4');
    const { graph } = effectFilters({ glow: 50 });
    try {
      execFileSync('ffmpeg', ['-hide_banner', '-y', '-i', probe, '-filter_complex', `[0:v]${graph}[v]`, '-map', '[v]', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', glowOut], { stdio: 'pipe' });
      ok(fs.existsSync(glowOut), 'glow split/blend graph accepted');
    } catch (err) {
      ok(false, `glow graph rejected: ${String(err.stderr || err.message).slice(-300)}`);
    }
  }

  // ── 5. End-to-end render: cut → reframe → captions → look/sig/music → card ─
  console.log('\n[5] end-to-end render (12s test video, 9:16 @1080)');
  {
    const src = path.join(tmp, 'src.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=12:size=1280x720:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', src], { stdio: 'pipe' });
    ok(fs.existsSync(src), 'source video generated');

    const info = await getVideoInfo(src);
    ok(info.width === 1280 && info.height === 720 && Math.abs(info.fps - 30) < 0.1, `probe: ${info.width}x${info.height}@${info.fps}`);

    // cut (followFace=true path keeps source res for the reframe pass)
    const seg = path.join(tmp, 'seg.mp4');
    await cutSegment(src, 2, 8, seg, { cwd: tmp });
    ok(fs.existsSync(seg), 'cutSegment produced a segment');
    const segInfo = await getVideoInfo(seg);
    ok(segInfo.width === 1280 && segInfo.height === 720, 'segment kept source resolution');

    // reframe: center-crop chain (no faces in testsrc → fallback path)
    const chain = await buildReframeChain({ ratio: '9:16', exportSize: '1080', followFace: false, iw: 1280, ih: 720, fps: 30, start: 2 });
    ok(chain.startsWith('crop='), `reframe chain built: ${chain.slice(0, 60)}`);
    const framed = path.join(tmp, 'framed.mp4');
    await makeClip(seg, 0, 6, framed, '9:16', '1080', { preFilter: chain, cwd: tmp });
    const framedInfo = await getVideoInfo(framed);
    ok(framedInfo.width === 1080 && framedInfo.height === 1920, `reframed to ${framedInfo.width}x${framedInfo.height} (9:16 @1080)`);

    // captions: synthetic whisper words + translation map + word background + effect
    const words = [];
    for (let i = 0; i < 24; i++) {
      words.push({ word: `word${i}`, start: 2 + i * 0.25, end: 2 + i * 0.25 + 0.24 });
    }
    const ass = buildAssFile(path.join(tmp, 'caps.ass'), { words, segments: [] }, 2, 8, {
      aspectRatio: '9:16', exportSize: '1080', captionStyle: 'Neon',
      captionBackground: 'word', captionEffect: 'glitter', captionSize: 50, captionOpacity: 90,
      captionShadow: 40, captionX: 0.5, captionY: 0.72,
      textColor: '#ffffff', highlightColor: '#00e5ff',
      translations: { 'word0 word1 word2': 'mot0 mot1 mot2' },
    });
    ok(Boolean(ass) && fs.existsSync(ass), 'ASS file built');
    const assText = fs.readFileSync(ass, 'utf8');
    ok(assText.includes('mot0 mot1 mot2'), 'translation applied to caption text');
    ok(assText.includes('SnipplyWord'), 'word background events present');
    ok(assText.includes('\\pos('), 'explicit x/y placement used');
    ok(assText.includes('PlayResX: 1080'), 'ASS PlayRes matches export size');

    // final pass: look + signature text + music in ONE encode
    const music = path.join(tmp, 'music.m4a');
    execFileSync('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5', '-c:a', 'aac', music], { stdio: 'pipe' });
    const settings = validateSettings({
      aspectRatio: '9:16', exportSize: '1080',
      look: 'teal_orange', lookStrength: 75, vignette: 40, filmGrain: 20,
      signature: { mode: 'text', text: '@snipply' },
      musicVolume: 40, muteVideo: false,
    }).settings;
    const final1 = path.join(tmp, 'final1.mp4');
    await renderFinal({ input: framed, output: final1, settings, assPath: ass, musicPath: music, cwd: tmp });
    const f1Info = await getVideoInfo(final1);
    ok(f1Info.width === 1080 && f1Info.height === 1920, `final ${f1Info.width}x${f1Info.height}`);
    ok(await hasAudio(final1), 'final has audio (music mixed)');
    const f1dur = await getVideoDuration(final1);
    ok(f1dur > 5.5 && f1dur < 6.5, `final duration ≈6s (${f1dur.toFixed(2)})`);

    // muteVideo without music → silent output
    const silent = path.join(tmp, 'silent.mp4');
    await renderFinal({ input: framed, output: silent, settings: validateSettings({ muteVideo: true }).settings, cwd: tmp });
    const silentDur = await getVideoDuration(silent);
    ok(silentDur > 0, 'muteVideo render succeeded');

    // end card append (image)
    const card = path.join(tmp, 'card.png');
    execFileSync('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1080x1920:d=1', '-frames:v', '1', card], { stdio: 'pipe' });
    const withCard = path.join(tmp, 'withcard.mp4');
    await appendEndCard({ input: final1, endcardPath: card, kind: 'endcard_image', output: withCard, dims: { w: 1080, h: 1920 }, duration: 2.5, cwd: tmp });
    const cardDur = await getVideoDuration(withCard);
    ok(cardDur > f1dur + 2 && cardDur < f1dur + 3.2, `end card added ≈2.5s (${cardDur.toFixed(2)}s total)`);
    const cInfo = await getVideoInfo(withCard);
    ok(cInfo.width === 1080 && cInfo.height === 1920, 'end card kept dimensions');
  }

  // ── 6. faceTrack.py runs and degrades gracefully ──────────────────────────
  console.log('\n[6] faceTrack.py');
  {
    const src = path.join(tmp, 'src.mp4');
    try {
      const out = execFileSync('python', [path.join(ROOT, 'scripts', 'faceTrack.py'), src, '0', '3'], {
        encoding: 'utf8', timeout: 120000, stdio: 'pipe',
      });
      const line = out.trim().split('\n').filter(Boolean).pop();
      const data = JSON.parse(line);
      ok(data && typeof data.ok === 'boolean', `faceTrack returned JSON (ok=${data.ok}${data.reason ? `, ${data.reason}` : ''})`);
    } catch (err) {
      // Non-zero exit only for missing python/opencv — everything else degrades in-band
      ok(false, `faceTrack.py crashed: ${String(err.message).slice(0, 200)}`);
    }
  }

  console.log(`\n===== ${pass} passed, ${fail} failed =====`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('SUITE CRASHED:', err);
  process.exit(1);
});
