import React, { useEffect, useRef, useState } from 'react';
import api from '../../utils/apiClient';
import useToastStore from '../../store/toastStore';
import useProcessingStore from '../../store/processingStore';
import Tooltip from '../../components/Tooltip';
import ClipTimeline from '../videos/ClipTimeline';
import { ToolHeader } from './ToolHeader';
import { card, field, muted, formatDuration } from './musicShared';

// Music → Clip a track / Compress a track. One audio file (chosen here, or handed over from an option card via `file`),
// sent to POST /api/music/edit-audio. Clip uses the Video Tools clip timeline in audio mode (waveform instead of pictures).
// The page owns `file`, so a clipped result can be passed straight to Compress.

const QUALITIES = [
  [320, 'Best (320)', 'Hard to tell from the original. Biggest MP3.'],
  [192, 'High (192)', 'A good default for music.'],
  [128, 'Good (128)', 'Fine for most listening, about two thirds the size of High.'],
  [96, 'Smaller (96)', 'Noticeably softer detail in music; fine for speech.'],
  [64, 'Smallest (64)', 'For speech or a rough draft only.'],
];

function formatBytes(n) {
  if (!(n > 0)) return '0 KB';
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

const btn = 'px-3 py-1.5 rounded-xl text-xs font-medium border transition-opacity duration-200 hover:opacity-70 disabled:opacity-40';
const btnStyle = { borderColor: 'var(--color-border)', color: 'var(--color-text)' };

export default function TrackEditor({ mode, file, onFile, onHelp, onCompressResult, ffmpegOk }) {
  const addToast = useToastStore((s) => s.addToast);
  const { startProcessing, stopProcessing } = useProcessingStore();
  const inputRef = useRef(null);
  const audioRef = useRef(null);
  const [url, setUrl] = useState(null);
  const [duration, setDuration] = useState(0);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState('');
  const [cutMode, setCutMode] = useState('keep');
  const [fadeIn, setFadeIn] = useState(0);
  const [fadeOut, setFadeOut] = useState(0);
  const [format, setFormat] = useState('original');
  const [kbps, setKbps] = useState(192);
  const [result, setResult] = useState(null); // { url, name, blob }

  useEffect(() => {
    setDuration(0); setStartSec(0); setEndSec(''); setResult(null);
    if (!file) { setUrl(null); return undefined; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  useEffect(() => () => { if (result?.url) URL.revokeObjectURL(result.url); }, [result]);

  const clip = mode === 'clip';
  const end = endSec === '' ? duration : Number(endSec);

  const run = async () => {
    const fd = new FormData();
    fd.append('audio', file);
    if (clip) {
      fd.append('startSec', String(startSec));
      fd.append('endSec', String(end));
      fd.append('mode', cutMode);
      fd.append('fadeInSec', String(fadeIn || 0));
      fd.append('fadeOutSec', String(fadeOut || 0));
      fd.append('format', format);
    } else {
      fd.append('purpose', 'compress');
      fd.append('format', 'mp3');
      fd.append('bitrateKbps', String(kbps));
    }
    startProcessing(clip ? 'Clipping…' : 'Compressing…', clip ? 'Cutting the track.' : 'Saving a smaller MP3.');
    try {
      const res = await api.postForm('/api/music/edit-audio', fd);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || (clip ? 'Clipping failed' : 'Compressing failed'));
      }
      const blob = await res.blob();
      const named = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
      setResult({ url: URL.createObjectURL(blob), name: named ? named[1] : (clip ? 'clip.mp3' : 'compressed.mp3'), blob });
      addToast(clip ? 'Track clipped' : 'Track compressed', 'success');
    } catch (err) {
      addToast(err.message, 'error');
    } finally {
      stopProcessing();
    }
  };

  return (
    <div className="space-y-4">
      <ToolHeader id={mode} label={clip ? 'Clip a track' : 'Compress a track'} onHelp={onHelp} />
      <section className="rounded-2xl border p-4 space-y-3" style={card}>
        <div className="flex flex-wrap items-center gap-2">
          <Tooltip text="Choose an audio file: MP3, WAV, M4A, OGG, FLAC and similar. Or press Clip or Compress on one of your music options.">
            <button type="button" onClick={() => inputRef.current?.click()} className={btn} style={btnStyle}>
              {file ? 'Change file' : 'Choose audio file'}
            </button>
          </Tooltip>
          {file && (
            <span className="text-xs truncate max-w-xs" style={muted}>
              {file.name} · {formatBytes(file.size)}{duration ? ` · ${formatDuration(duration)}` : ''}
            </span>
          )}
          <input
            ref={inputRef} type="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac,.aac,.opus" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }}
          />
        </div>
        {url && (
          <Tooltip text="Play the track. On the timeline below, the white line follows it.">
            <audio
              ref={audioRef} src={url} controls className="w-full"
              onLoadedMetadata={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
            />
          </Tooltip>
        )}
      </section>

      {file && clip && (
        <section className="rounded-2xl border p-4 space-y-3" style={card}>
          <ClipTimeline
            audio src={url} videoRef={audioRef} duration={duration}
            startSec={startSec} endSec={endSec} onStartChange={setStartSec} onEndChange={setEndSec}
          />
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs" style={muted}>Start (seconds)</span>
              <Tooltip text="Where the part begins. Matches the start marker on the timeline.">
                <input type="number" min={0} step={0.1} max={duration || undefined} value={startSec} onChange={(e) => setStartSec(Number(e.target.value))} className="w-full px-2 py-1.5 rounded-xl border text-xs" style={field} />
              </Tooltip>
            </label>
            <label className="block space-y-1">
              <span className="text-xs" style={muted}>End (seconds)</span>
              <Tooltip text="Where the part finishes. Matches the end marker on the timeline.">
                <input type="number" min={0} step={0.1} max={duration || undefined} value={endSec === '' ? (duration ? Math.round(duration * 10) / 10 : '') : endSec} onChange={(e) => setEndSec(e.target.value)} className="w-full px-2 py-1.5 rounded-xl border text-xs" style={field} />
              </Tooltip>
            </label>
          </div>
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium" style={muted}>What do you want?</legend>
            {[
              ['keep', 'Keep this part', 'The new file is only the section between the markers.'],
              ['remove', 'Cut this part out', 'The section between the markers is removed, and what is left is joined up into one file.'],
            ].map(([val, label, tip]) => (
              <Tooltip key={val} text={tip}>
                <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text)' }}>
                  <input type="radio" name="musicClipMode" checked={cutMode === val} onChange={() => setCutMode(val)} />
                  {label}
                </label>
              </Tooltip>
            ))}
          </fieldset>
          <div className="grid grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-xs" style={muted}>Fade in (s)</span>
              <Tooltip text="Starts quietly and brings the volume up over this many seconds. 0 = no fade. Makes an MP3.">
                <input type="number" min={0} max={10} step={0.5} value={fadeIn} onChange={(e) => setFadeIn(Number(e.target.value))} className="w-full px-2 py-1.5 rounded-xl border text-xs" style={field} />
              </Tooltip>
            </label>
            <label className="block space-y-1">
              <span className="text-xs" style={muted}>Fade out (s)</span>
              <Tooltip text="Fades down to silence over the last few seconds, so it does not stop abruptly. 0 = no fade. Makes an MP3.">
                <input type="number" min={0} max={10} step={0.5} value={fadeOut} onChange={(e) => setFadeOut(Number(e.target.value))} className="w-full px-2 py-1.5 rounded-xl border text-xs" style={field} />
              </Tooltip>
            </label>
            <label className="block space-y-1">
              <span className="text-xs" style={muted}>Save as</span>
              <Tooltip text="Same file type keeps the sound exactly as it was, but fades or cutting a middle part out make an MP3. Choose MP3 or WAV to force a type.">
                <select value={format} onChange={(e) => setFormat(e.target.value)} className="w-full px-2 py-1.5 rounded-xl border text-xs" style={field}>
                  <option value="original">Same type</option>
                  <option value="mp3">MP3</option>
                  <option value="wav">WAV (large)</option>
                </select>
              </Tooltip>
            </label>
          </div>
        </section>
      )}

      {file && !clip && (
        <section className="rounded-2xl border p-4 space-y-2" style={card}>
          <p className="text-xs font-medium" style={muted}>Quality</p>
          {QUALITIES.map(([k, label, tip]) => (
            <Tooltip key={k} text={tip}>
              <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text)' }}>
                <input type="radio" name="musicCompressQuality" checked={kbps === k} onChange={() => setKbps(k)} />
                <span className="flex-1">{label}</span>
                {duration > 0 && <span style={muted}>about {formatBytes(k * 125 * duration)}</span>}
              </label>
            </Tooltip>
          ))}
          {duration > 0 && kbps * 125 * duration >= file.size && (
            <p className="text-xs" style={{ color: '#b45309' }}>This file is already about that size or smaller. Choose a lower quality to make it smaller.</p>
          )}
        </section>
      )}

      {file && (
        <Tooltip text={clip ? 'Make the new, shorter file. Your original is not changed.' : 'Make the smaller MP3. Your original is not changed.'}>
          <button
            type="button" onClick={run} disabled={!ffmpegOk || !duration}
            className="px-4 py-2 rounded-xl text-sm font-medium transition-opacity duration-200 hover:opacity-80 disabled:opacity-40"
            style={{ background: 'var(--color-primary)', color: '#fff' }}
          >
            {clip ? 'Clip track' : 'Compress track'}
          </button>
        </Tooltip>
      )}

      {result && (
        <section className="rounded-2xl border p-4 space-y-2" style={card}>
          <p className="text-xs font-medium" style={muted}>
            Result · {formatBytes(result.blob.size)}
            {!clip && file.size > 0 && result.blob.size < file.size ? ` (${Math.round((1 - result.blob.size / file.size) * 100)}% smaller)` : ''}
          </p>
          <Tooltip text="Listen to the new file before you save it.">
            <audio src={result.url} controls className="w-full" />
          </Tooltip>
          <div className="flex flex-wrap gap-2">
            <Tooltip text="Save the new file to your computer.">
              <a href={result.url} download={result.name} className={btn} style={btnStyle}>Download {result.name}</a>
            </Tooltip>
            {clip && (
              <Tooltip text="Open Compress a track with this clip, to make it smaller.">
                <button type="button" className={btn} style={btnStyle} onClick={() => onCompressResult(new File([result.blob], result.name, { type: result.blob.type }))}>
                  Compress this →
                </button>
              </Tooltip>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
