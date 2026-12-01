'use strict';

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs/promises');
const { getLogger } = require('../middleware/requestContext');
const { aiLimiter } = require('../middleware/aiRateLimit');
const { ffmpegRoute } = require('../middleware/ffmpegRoute');
const { captureIf, makeFingerprint } = require('../services/SuggestionService');
const {
  checkFfmpeg, MAX_VIDEO_BYTES, extensionForMime, probeVideo, planAudioTrim, trimAudio, withTempDir, readOutputFile,
} = require('../services/videoFfmpeg');
const { askTutor } = require('../services/videoTutor');
const { suggestMood } = require('../services/music/moodSuggest');
const { MOOD_PRESETS, CUSTOM_ID, buildMusicPrompt } = require('../services/music/musicPrompts');
const { getMusicProvider } = require('../services/music/musicProviders');
const {
  mixMusicWithVideo, mixVoiceIntoMusic, normalizeMixSettings, normalizeVoiceSettings, prepareVoiceover,
  normalizeFitSettings, detectSceneCuts,
} = require('../services/music/musicFit');
const {
  MAX_TEXT_CHARS, normalizeSpeech, getVoiceProvider,
} = require('../services/music/voiceProviders');
const { videoJobGate } = require('../services/videoJobGate');
const {
  createJob, runJob, regenerateOption, addOption, refitJob, runUploadedTrackJob, getJob, removeJob, publicJob,
  normalizeSeed, normalizeMusicLength, MIN_MUSIC_ONLY_S, MAX_OPTIONS,
} = require('../services/music/musicJobs');
const { saveAsset, getUserUsageBytes, LIBRARY_QUOTA_BYTES } = require('../services/videoLibraryService');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_VIDEO_BYTES } });
const MAX_VOICE_BYTES = 40 * 1024 * 1024;
const voiceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_VOICE_BYTES } });

// Long videos mean long WAVs on disk (3 options x 10 MB/min) — keep the default modest.
const MAX_VIDEO_SEC = Number(process.env.MUSIC_MAX_VIDEO_SEC || 300);

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const NO_VIDEO_MSG = 'This music was made without a video, so there is no video to mix it with. Download the audio, or make music for a video.';

function findOption(req, res, { needFit = true, needVideo = false } = {}) {
  const job = getJob(req.params.id, req.user.id);
  if (!job) { res.status(404).json({ error: 'That music job was not found or has expired — generate again.' }); return null; }
  const opt = job.options[Number(req.params.n)];
  if (!opt) { res.status(404).json({ error: 'Unknown option' }); return null; }
  if (needFit && opt.status !== 'ready') { res.status(409).json({ error: 'That option is not ready' }); return null; }
  if (needVideo && job.mode === 'music-only') { res.status(409).json({ error: NO_VIDEO_MSG }); return null; }
  return { job, opt };
}

// The Music tutor (the round button on the Music page). It is the Video Tools tutor's brain and catalogue (services/videoTutor.js),
// so one answer can point at tools on either page; only the wording on the client differs. A "missing"/"partly" answer is also
// noted in the Suggestions inbox, once per distinct gap.
router.post('/tutor', aiLimiter, async (req, res) => {
  try {
    const { messages, currentTool } = req.body || {};
    const reply = await askTutor(req.user.id, { messages, currentTool: typeof currentTool === 'string' ? currentTool : '' });
    if ((reply.verdict === 'missing' || reply.verdict === 'partly') && reply.missing) {
      const asked = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m?.role === 'user')?.content || '';
      const key = reply.missing.toLowerCase().replace(/[^a-z0-9 ]+/g, '').split(' ').filter(Boolean).slice(0, 12).join(' ');
      captureIf(true, {
        userId: req.user.id,
        source: 'musicTutor',
        category: 'other',
        fingerprint: makeFingerprint('musicTutor', `gap:${key}`),
        title: `Music: people want "${reply.missing.slice(0, 70)}"`,
        body: `The Music tutor could not fully help.\n\nAsked: "${String(asked).slice(0, 300)}"\nMissing: ${reply.missing}\n\nWorth considering as a new tool or an addition to an existing one.`,
        context: 'server/routes/music.js /tutor',
      }).catch(() => {});
    }
    res.json(reply);
  } catch (err) {
    getLogger().error({ err }, '[music/tutor]');
    res.status(err.status || 500).json({ error: err.status === 400 ? err.message : 'The tutor could not answer just now. Try again in a moment.' });
  }
});

// "Not sure which mood?": a sentence about the video in, one of the ready-made moods (and a tempo) out.
router.post('/suggest-mood', aiLimiter, async (req, res) => {
  try {
    res.json(await suggestMood(req.user.id, req.body?.description));
  } catch (err) {
    if (!err.status) getLogger().error({ err }, '[music/suggest-mood]');
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not suggest a mood just now. Try again, or choose one yourself.' });
  }
});

// Clip a track / Compress a track: any audio file in, a new file out (nothing kept on the server). Clip sends start/end/mode/fades/format;
// Compress sends purpose=compress, format=mp3 and bitrateKbps for the whole file. Same plan and ffmpeg call as Video Tools → Trim audio.
const EDIT_AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.ogg', '.oga', '.flac', '.aac', '.opus', '.wma', '.webm']);
router.post('/edit-audio', upload.single('audio'), ffmpegRoute('edit-audio', async (req, res) => {
  if (!req.file?.buffer?.length) return res.status(400).json({ error: 'Choose an audio file first.' });
  const ext = path.extname(String(req.file.originalname || '')).toLowerCase();
  const inExt = EDIT_AUDIO_EXTS.has(ext) ? ext : '.mp3';
  const base = path.basename(String(req.file.originalname || 'audio'), path.extname(String(req.file.originalname || ''))).replace(/[^\w .-]+/g, '_').slice(0, 80) || 'audio';
  const b = req.body || {};
  const out = await withTempDir(async (dir) => {
    const inputPath = path.join(dir, `in${inExt}`);
    await fs.writeFile(inputPath, req.file.buffer);
    const info = await probeVideo(inputPath);
    let plan;
    try {
      plan = planAudioTrim({
        startSec: b.startSec, endSec: b.endSec, mode: b.mode === 'remove' ? 'remove' : 'keep',
        fadeInSec: b.fadeInSec, fadeOutSec: b.fadeOutSec, format: ['mp3', 'wav'].includes(b.format) ? b.format : 'original',
        bitrateKbps: b.bitrateKbps, durationSec: info.duration, inputExt: inExt,
      });
    } catch (err) {
      const e = new Error(err.message);
      e.status = 400;
      throw e;
    }
    const outputPath = path.join(dir, `out${plan.outExt}`);
    await trimAudio(inputPath, outputPath, plan);
    return { buffer: await readOutputFile(outputPath), plan };
  });
  const suffix = b.purpose === 'compress' ? `-${out.plan.kbps}k` : '-clip';
  res.set('Content-Type', out.plan.mime);
  res.set('Content-Disposition', `attachment; filename="${base}${suffix}${out.plan.outExt}"`);
  return res.send(out.buffer);
}, { source: 'music', routePrefix: 'music' }));

router.get('/status', async (req, res) => {
  const ffmpeg = await checkFfmpeg();
  const provider = getMusicProvider().describe();
  const voiceBackend = getVoiceProvider();
  const voiceProvider = voiceBackend.describe();
  await captureIf(!ffmpeg, {
    userId: req.user.id,
    source: 'music',
    category: 'alert',
    fingerprint: makeFingerprint('music', 'ffmpeg-unavailable'),
    title: 'Music: ffmpeg not available',
    body: 'checkFfmpeg() returned false on /api/music/status — fitting and mixing music will fail. Check the ffmpeg binary/PATH on this deployment.',
    context: 'server/routes/music.js /status',
  });
  await captureIf(!provider.configured, {
    userId: req.user.id,
    source: 'music',
    category: 'alert',
    fingerprint: makeFingerprint('music', 'provider-not-configured'),
    title: 'Music: generation backend not configured',
    body: `${provider.note || 'The music backend is not configured.'} Set REPLICATE_API_TOKEN on this deployment.`,
    context: 'server/routes/music.js /status',
  });
  res.json({
    ffmpeg,
    provider,
    maxUploadMb: Math.round(MAX_VIDEO_BYTES / (1024 * 1024)),
    maxVideoSec: MAX_VIDEO_SEC,
    musicOnly: { minSec: MIN_MUSIC_ONLY_S, maxSec: MAX_VIDEO_SEC },
    maxOptions: MAX_OPTIONS,
    // Shown before Generate only when the owner sets MUSIC_COST_PER_RUN_USD (what one generation costs on the provider); never guessed.
    costPerRunUsd: Number(process.env.MUSIC_COST_PER_RUN_USD) > 0 ? Number(process.env.MUSIC_COST_PER_RUN_USD) : null,
    voice: { provider: voiceProvider, voices: voiceBackend.voices, maxChars: MAX_TEXT_CHARS, maxUploadMb: Math.round(MAX_VOICE_BYTES / (1024 * 1024)) },
    moods: [...MOOD_PRESETS.map((m) => ({ id: m.id, label: m.label, defaultBpm: m.defaultBpm })), { id: CUSTOM_ID, label: 'Custom prompt' }],
  });
});

// Upload the video, start generating 3 options in the background, answer straight away; the
// client polls GET /jobs/:id. Generation takes tens of seconds per option, so it must not hold a request open.
// With a `track` file the user's own music is fitted instead of generating any (no provider, no cost).
function audioExt(file) {
  const ext = path.extname(String(file.originalname || '')).toLowerCase();
  return /^\.[a-z0-9]{1,5}$/.test(ext) ? ext : '';
}

router.post('/jobs', aiLimiter, upload.fields([{ name: 'video', maxCount: 1 }, { name: 'track', maxCount: 1 }]), ffmpegRoute('jobs', async (req, res) => {
  const file = req.files?.video?.[0];
  const trackFile = req.files?.track?.[0] || null;
  // No video but a length = music only ("from a description"): nothing to mix with, the options are audio.
  const musicOnly = !file && !trackFile && req.body?.durationS !== undefined && req.body?.durationS !== '';
  if (!musicOnly && !file?.buffer?.length) return res.status(400).json({ error: 'Choose a video file first' });
  if (trackFile && !trackFile.buffer?.length) return res.status(400).json({ error: 'That music file is empty' });
  let lengthS = null;
  if (musicOnly) {
    lengthS = normalizeMusicLength(req.body.durationS, MAX_VIDEO_SEC);
    if (!lengthS) return res.status(400).json({ error: `Choose a length from ${MIN_MUSIC_ONLY_S} seconds to ${Math.round(MAX_VIDEO_SEC / 60)} minutes.` });
  }

  const provider = getMusicProvider();
  const info = provider.describe();
  if (!trackFile && !info.configured) return res.status(503).json({ error: info.note || 'Music generation is not set up on this server.' });

  let promptInfo = null;
  if (!trackFile) {
    try {
      promptInfo = buildMusicPrompt({ mood: req.body?.mood, custom: req.body?.prompt, bpm: req.body?.bpm });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  let job;
  try {
    job = await createJob({
      userId: req.user.id,
      videoFile: musicOnly ? null : { buffer: file.buffer, ext: extensionForMime(file.mimetype) },
      durationS: musicOnly ? lengthS : 0,
      hasAudio: false,
      seed: normalizeSeed(req.body?.seed),
      promptInfo,
      providerName: trackFile ? 'your own track' : info.name,
      trackFile: trackFile ? { buffer: trackFile.buffer, ext: audioExt(trackFile) } : null,
    });
  } catch (err) {
    if (err.code === 'MUSIC_BUSY') return res.status(429).json({ error: err.message });
    throw err;
  }

  if (musicOnly) {
    runJob(job, provider).catch((err) => {
      getLogger().error({ err }, '[music/jobs music-only]');
      job.status = 'failed';
      job.stage = 'Failed';
      job.error = String(err.message || err).slice(0, 300);
    });
    return res.status(202).json(publicJob(job));
  }

  // Probe after the file is on disk: the real duration decides everything downstream.
  let probe;
  try {
    probe = await probeVideo(job.videoPath);
  } catch {
    await removeJob(job);
    return res.status(400).json({ error: 'That file could not be read as a video.' });
  }
  if (!probe.width || !probe.duration || probe.duration < 1) {
    await removeJob(job);
    return res.status(400).json({ error: 'That file does not look like a video with a picture and a length.' });
  }
  if (probe.duration > MAX_VIDEO_SEC) {
    await removeJob(job);
    return res.status(400).json({ error: `Videos over ${Math.round(MAX_VIDEO_SEC / 60)} minutes are not supported yet (yours is ${Math.round(probe.duration)}s).` });
  }
  job.durationS = probe.duration;
  job.hasAudio = probe.hasAudio;

  if (trackFile) {
    let trackProbe;
    try {
      trackProbe = await probeVideo(job.trackPath);
    } catch {
      await removeJob(job);
      return res.status(400).json({ error: 'That music file could not be read. Try an MP3, WAV or M4A.' });
    }
    if (!trackProbe.hasAudio || !(trackProbe.duration > 0)) {
      await removeJob(job);
      return res.status(400).json({ error: 'That file has no audio in it.' });
    }
    runUploadedTrackJob(job).catch((err) => {
      getLogger().error({ err }, '[music/jobs track]');
      job.status = 'failed';
      job.stage = 'Failed';
      job.error = String(err.message || err).slice(0, 300);
    });
    return res.status(202).json(publicJob(job));
  }

  runJob(job, provider).catch((err) => {
    getLogger().error({ err }, '[music/jobs run]');
    job.status = 'failed';
    job.stage = 'Failed';
    job.error = String(err.message || err).slice(0, 300);
  });
  return res.status(202).json(publicJob(job));
}, { source: 'music', routePrefix: 'music' }));

router.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'That music job was not found or has expired — generate again.' });
  res.json(publicJob(job));
});

router.delete('/jobs/:id', async (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'Not found' });
  await removeJob(job);
  res.json({ ok: true });
});

// Make one option again (new seed, or the seed given), or add one more from the same description. Only for generated
// music, and only when nothing else is running on the job. Answers at once; the page polls like for a new job.
function findIdleGeneratedJob(req, res) {
  const job = getJob(req.params.id, req.user.id);
  if (!job) { res.status(404).json({ error: 'That music job was not found or has expired — generate again.' }); return null; }
  if (job.source !== 'generated') { res.status(409).json({ error: 'Your own track has nothing to make again.' }); return null; }
  if (job.status === 'running') { res.status(409).json({ error: 'Wait for the music to finish first.' }); return null; }
  const provider = getMusicProvider();
  const info = provider.describe();
  if (!info.configured) { res.status(503).json({ error: info.note || 'Music generation is not set up on this server.' }); return null; }
  return { job, provider };
}

router.post('/jobs/:id/options/:n/regenerate', aiLimiter, (req, res) => {
  const found = findIdleGeneratedJob(req, res);
  if (!found) return;
  const { job, provider } = found;
  const n = Number(req.params.n);
  if (!job.options[n]) return res.status(404).json({ error: 'Unknown option' });
  regenerateOption(job, provider, n, { seed: normalizeSeed(req.body?.seed) }).catch((err) => {
    getLogger().error({ err }, '[music/regenerate]');
    job.status = 'done';
    job.stage = 'Ready';
  });
  return res.status(202).json(publicJob(job));
});

router.post('/jobs/:id/options', aiLimiter, (req, res) => {
  const found = findIdleGeneratedJob(req, res);
  if (!found) return;
  const { job, provider } = found;
  if (job.options.length >= MAX_OPTIONS) return res.status(409).json({ error: `That is the most options one set can have (${MAX_OPTIONS}). Make a new set instead.` });
  addOption(job, provider, { seed: normalizeSeed(req.body?.seed) }).catch((err) => {
    getLogger().error({ err }, '[music/add-option]');
    job.status = 'done';
    job.stage = 'Ready';
  });
  return res.status(202).json(publicJob(job));
});

// Change the fades and where the music starts, for every ready option, without generating anything (no cost): they are fitted
// again from the clip they came from. Answers at once; the page polls like for a new job.
router.post('/jobs/:id/fit', (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'That music job was not found or has expired — generate again.' });
  if (job.status === 'running') return res.status(409).json({ error: 'Wait for the music to finish first.' });
  const settings = normalizeFitSettings(req.body || {}, job.durationS);
  refitJob(job, settings).catch((err) => {
    getLogger().error({ err }, '[music/fit]');
    job.status = 'done';
    job.stage = 'Ready';
  });
  return res.status(202).json(publicJob(job));
});

// Where the picture cuts in the video (seconds), for placing the voice and the music start. Found once and kept with the job.
router.get('/jobs/:id/cuts', ffmpegRoute('cuts', async (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'That music job was not found or has expired — generate again.' });
  if (job.mode === 'music-only' || !job.videoPath) return res.json({ cuts: [] });
  if (!job.cuts) job.cuts = await detectSceneCuts(job.videoPath, job.durationS);
  return res.json({ cuts: job.cuts });
}, { source: 'music', routePrefix: 'music' }));

// The fitted music (WAV), exactly the video's (or the chosen) length with fades. For music made without a video that has a
// voiceover, this is the music with the voice mixed in (volume, ducking, voiceVolume, voiceStart as for the video export);
// `?musicOnly=1` always gives the music alone, which is what Mix audio and the video exports start from.
async function ensureAudioMixRender(job, opt, query) {
  const settings = normalizeMixSettings({ volume: query.volume, ducking: query.ducking });
  const voice = normalizeVoiceSettings({ voiceVolume: query.voiceVolume, voiceStartS: query.voiceStart }, job.durationS);
  const tag = `_v${job.voice.rev}_${Math.round(voice.volume * 100)}_${Math.round(voice.startS * 10)}`;
  const outPath = path.join(job.dir, `audiomix_${opt.n}_r${opt.rev || 0}_${Math.round(settings.volume * 100)}_${settings.ducking}${tag}.wav`);
  const exists = await fs.access(outPath).then(() => true, () => false);
  if (!exists) {
    const partPath = outPath.replace(/\.wav$/, '.part.wav');
    await mixVoiceIntoMusic({
      musicPath: opt.fitPath, voicePath: job.voice.path, outPath: partPath, durationS: job.durationS, ...settings, voice,
    });
    await fs.rename(partPath, outPath);
  }
  return outPath;
}

router.get('/jobs/:id/options/:n/audio', ffmpegRoute('audio', async (req, res) => {
  const found = findOption(req, res);
  if (!found) return;
  const { job, opt } = found;
  if (job.mode === 'music-only' && job.voice && !req.query.musicOnly) {
    const outPath = await ensureAudioMixRender(job, opt, req.query);
    return res.download(outPath, `music-with-voice-${stamp()}-option${opt.n + 1}.wav`);
  }
  return res.download(opt.fitPath, `music-${stamp()}-option${opt.n + 1}.wav`);
}, { source: 'music', routePrefix: 'music' }));

// Mixed video. `preview=1` renders a small fast copy for the browser; otherwise the full export.
// Renders are cached per (option, volume, ducking, kind) inside the job's directory.
// Render (or reuse) the mixed video for an option; returns the file path.
async function ensureMixRender(job, opt, kind, query) {
  const preview = kind === 'preview';
  const settings = normalizeMixSettings({ volume: query.volume, ducking: query.ducking });
  // A voiceover changes the render, so its identity (rev), level and start are part of the cache name.
  const voice = job.voice ? normalizeVoiceSettings({ voiceVolume: query.voiceVolume, voiceStartS: query.voiceStart }, job.durationS) : null;
  const voiceTag = voice ? `_v${job.voice.rev}_${Math.round(voice.volume * 100)}_${Math.round(voice.startS * 10)}` : '';
  const outPath = path.join(job.dir, `${kind}_${opt.n}_r${opt.rev || 0}_${Math.round(settings.volume * 100)}_${settings.ducking}${voiceTag}.mp4`);
  const exists = await fs.access(outPath).then(() => true, () => false);
  if (!exists) {
    // Render to a temp name then rename, so two requests for the same render never read a half-written file.
    const partPath = outPath.replace(/\.mp4$/, '.part.mp4');
    await mixMusicWithVideo({
      videoPath: job.videoPath,
      musicPath: opt.fitPath,
      outPath: partPath,
      durationS: job.durationS,
      hasAudio: job.hasAudio,
      ...settings,
      preview,
      voicePath: voice ? job.voice.path : null,
      voice,
    });
    await fs.rename(partPath, outPath);
  }
  return { outPath, settings, voice };
}

function mixedVideoRoute(kind) {
  const preview = kind === 'preview';
  return ffmpegRoute(`${kind}`, async (req, res) => {
    const found = findOption(req, res, { needVideo: true });
    if (!found) return;
    const { job, opt } = found;
    const { outPath } = await ensureMixRender(job, opt, kind, req.query);
    if (preview) return res.sendFile(outPath);
    return res.download(outPath, `video-with-music-${stamp()}-option${opt.n + 1}.mp4`);
  }, { source: 'music', routePrefix: 'music' });
}
// Voiceover: either an uploaded recording (`voice` file) or a script read by an AI voice
// (`text`, optional `voice` id and `speed`). One per job — adding another replaces it. It is converted to a
// known WAV format here; level and start time are chosen at render time (voiceVolume / voiceStart).
router.post('/jobs/:id/voiceover', aiLimiter, voiceUpload.single('voice'), ffmpegRoute('voiceover', async (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'That music job was not found or has expired — generate again.' });
  if (job.status !== 'done') return res.status(409).json({ error: 'Wait for the music to finish first.' });

  let srcBuffer;
  let source;
  let speech = null;
  if (req.file?.buffer?.length) {
    srcBuffer = req.file.buffer;
    source = 'upload';
  } else {
    const provider = getVoiceProvider();
    try {
      speech = normalizeSpeech({ text: req.body?.text, voice: req.body?.voice, speed: req.body?.speed }, provider.voices);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const info = provider.describe();
    if (!info.configured) return res.status(503).json({ error: info.note || 'AI voices are not set up on this server.' });
    try {
      srcBuffer = await provider.speak(speech);
    } catch (err) {
      getLogger().error({ err }, '[music/voiceover speak]');
      return res.status(502).json({ error: String(err.message || 'The voice could not be generated').slice(0, 300) });
    }
    source = 'tts';
  }

  job.voiceRev = (job.voiceRev || 0) + 1; // never reused, even after the voiceover is removed
  const rev = job.voiceRev;
  const srcPath = path.join(job.dir, `voice_src_${rev}${source === 'upload' ? audioExt(req.file) : '.audio'}`);
  const outPath = path.join(job.dir, `voice_${rev}.wav`);
  await fs.writeFile(srcPath, srcBuffer);
  try {
    await videoJobGate.run(() => prepareVoiceover(srcPath, outPath));
  } catch {
    await fs.rm(srcPath, { force: true }).catch(() => {});
    return res.status(400).json({ error: source === 'upload' ? 'That voice file could not be read. Try an MP3, WAV or M4A.' : 'The generated voice could not be processed.' });
  }
  const probe = await probeVideo(outPath).catch(() => null);
  await fs.rm(srcPath, { force: true }).catch(() => {});
  if (!probe || !(probe.duration > 0.2)) {
    await fs.rm(outPath, { force: true }).catch(() => {});
    return res.status(400).json({ error: 'That voice recording has no audio in it.' });
  }

  if (job.voice?.path) await fs.rm(job.voice.path, { force: true }).catch(() => {});
  job.voice = {
    path: outPath,
    rev,
    source,
    durationS: probe.duration,
    text: speech?.text || null,
    voiceId: speech?.voice || null,
  };
  res.status(201).json(publicJob(job));
}, { source: 'music', routePrefix: 'music' }));

router.delete('/jobs/:id/voiceover', async (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'That music job was not found or has expired — generate again.' });
  if (job.voice?.path) await fs.rm(job.voice.path, { force: true }).catch(() => {});
  job.voice = null;
  res.json(publicJob(job));
});

// The voiceover on its own (as the mixer receives it), for a quick listen.
router.get('/jobs/:id/voiceover/audio', (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job?.voice) return res.status(404).json({ error: 'No voiceover on this job' });
  res.sendFile(job.voice.path);
});

router.get('/jobs/:id/options/:n/preview', mixedVideoRoute('preview'));
router.get('/jobs/:id/options/:n/video', mixedVideoRoute('export'));

// Save the full-quality mixed video to Saved media (Video Tools' library), so it can be captioned,
// joined, annotated and so on. Body: { title?, volume?, ducking? } (same settings as the export).
router.post('/jobs/:id/options/:n/save', ffmpegRoute('save', async (req, res) => {
  const found = findOption(req, res, { needVideo: true });
  if (!found) return;
  const { job, opt } = found;
  const { outPath, settings, voice } = await ensureMixRender(job, opt, 'export', req.body || {});
  const buffer = await fs.readFile(outPath);

  const used = await getUserUsageBytes(req.user.id);
  if (used + buffer.length > LIBRARY_QUOTA_BYTES) {
    return res.status(413).json({ error: `Library is full (${Math.round(LIBRARY_QUOTA_BYTES / (1024 * 1024))}MB limit) — delete some saved items first` });
  }
  const own = job.source === 'upload';
  const item = await saveAsset(req.user.id, buffer, {
    title: String(req.body?.title || '').trim().slice(0, 120) || `Video with ${voice ? 'music and voiceover' : 'music'} ${stamp()}`,
    tool: 'music',
    mediaType: 'video',
    mimeType: 'video/mp4',
    transaction: {
      tool: 'music',
      source: job.source,
      mood: own ? undefined : job.mood,
      prompt: own ? undefined : job.prompt,
      bpm: own ? undefined : job.bpm,
      volume: settings.volume,
      ducking: settings.ducking,
      option: opt.n + 1,
      voiceover: voice ? {
        source: job.voice.source,
        text: job.voice.text,
        voice: job.voice.voiceId,
        volume: voice.volume,
        startS: voice.startS,
      } : undefined,
    },
    metadata: { durationS: job.durationS },
  });
  res.status(201).json(item);
}, { source: 'music', routePrefix: 'music' }));

module.exports = router;
