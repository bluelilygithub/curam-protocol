import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import useToastStore from '../store/toastStore';
import { DEFAULT_FEATURE_ACCESS } from '../utils/featureAccess';
import { useVoice } from '../hooks/useVoice';
import { useIcon } from '../providers/IconProvider';
import useSpeaker from './talk/useSpeaker';
import { toSpeakable } from './talk/talkUtils.mjs';
import Tooltip from '../components/Tooltip';
import VideoStudyPanel from './youtube/VideoStudyPanel';
import AiTranscriptDialog from './youtube/AiTranscriptDialog';
import DownloadDialog from './youtube/DownloadDialog';
import ChaptersPanel from './youtube/ChaptersPanel';
import FavLabelsDialog from './youtube/FavLabelsDialog';
import SaveListDialog from './youtube/SaveListDialog';
import { offerUndo } from '../utils/binUndo';
import SelectBar from './youtube/SelectBar';
import useSelection from './youtube/useSelection';
import YoutubeTutorChat from './youtube/YoutubeTutorChat';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import { GUIDE_TOOLS, HOW_IT_WORKS } from './youtube/youtubeTools.mjs';
import { startYoutubeTour, TOUR_KEY as YT_TOUR_KEY } from '../utils/tours/youtubeTour';
import { embedSrc, formatTime, transcriptParagraphs, transcriptCopyText, splitPoint, pointsCopyText, collectLabels, searchFavourites, groupFavourites, noteHref, UNCATEGORISED, TRANSCRIPTS_CHANGED } from './youtube/youtubeFormat.mjs';

// Which videos have an AI-written transcript saved (so cards can say so wherever a saved video is shown).
const TranscriptsContext = React.createContext(new Set());

function TranscriptSavedLabel({ videoId, style }) {
  const saved = React.useContext(TranscriptsContext);
  if (!saved.has(videoId)) return null;
  return (
    <span title="An AI-written transcript is saved with this video." style={{ position: 'absolute', top: 6, left: 6, background: 'var(--color-primary)', color: '#fff', fontSize: '0.62rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4, ...style }}>
      Transcript saved
    </span>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseDuration(iso) {
  if (!iso) return null;
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return iso;
  const h   = parseInt(m[1] || 0);
  const min = parseInt(m[2] || 0);
  const s   = parseInt(m[3] || 0);
  if (h > 0) return `${h}:${String(min).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${min}:${String(s).padStart(2, '0')}`;
}

function fmtViews(n) {
  if (!n) return null;
  const v = parseInt(n);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M views`;
  if (v >= 1_000)     return `${(v / 1_000).toFixed(0)}K views`;
  return `${v} views`;
}

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const d = Math.floor(diff / 86_400_000);
  if (d < 1)   return 'today';
  if (d < 7)   return `${d}d ago`;
  if (d < 30)  return `${Math.floor(d / 7)}w ago`;
  if (d < 365) return `${Math.floor(d / 30)}mo ago`;
  return `${Math.floor(d / 365)}y ago`;
}

function looksLikeNLP(text) {
  if (text.trim().split(/\s+/).length > 3) return true;
  const keywords = /\b(short|medium|long|video|tutorial|today|week|month|year|hour|recent|latest|popular|views|rating|new|old)\b/i;
  return keywords.test(text);
}

function youtubeUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

// ── Filter options ────────────────────────────────────────────────────────────

const PUBLISHED_AFTER_OPTIONS = [
  { label: 'Any time',   key: '',      getIso: null },
  { label: 'Past hour',  key: 'hour',  getIso: () => new Date(Date.now() - 3_600_000).toISOString() },
  { label: 'Today',      key: 'today', getIso: () => new Date(Date.now() - 86_400_000).toISOString() },
  { label: 'This week',  key: 'week',  getIso: () => new Date(Date.now() - 7 * 86_400_000).toISOString() },
  { label: 'This month', key: 'month', getIso: () => new Date(Date.now() - 30 * 86_400_000).toISOString() },
  { label: 'This year',  key: 'year',  getIso: () => new Date(Date.now() - 365 * 86_400_000).toISOString() },
];

const DURATION_OPTIONS = [
  { label: 'Any duration',      value: 'any'    },
  { label: 'Short (< 4 min)',   value: 'short'  },
  { label: 'Medium (4–20 min)', value: 'medium' },
  { label: 'Long (> 20 min)',   value: 'long'   },
];

const ORDER_OPTIONS = [
  { label: 'Relevance',  value: 'relevance' },
  { label: 'Date',       value: 'date'      },
  { label: 'View count', value: 'viewCount' },
  { label: 'Rating',     value: 'rating'    },
];

const PUBLISHED_LABEL = Object.fromEntries(PUBLISHED_AFTER_OPTIONS.map(o => [o.key, o.label]));
const DURATION_LABEL  = Object.fromEntries(DURATION_OPTIONS.map(o => [o.value, o.label]));
const ORDER_LABEL     = Object.fromEntries(ORDER_OPTIONS.map(o => [o.value, o.label]));

// ── Shared styles ─────────────────────────────────────────────────────────────

const selectStyle = {
  padding: '0.4rem 0.6rem',
  borderRadius: '0.5rem',
  border: '1px solid var(--color-border)',
  background: 'var(--color-bg)',
  color: 'var(--color-text)',
  fontSize: '0.8rem',
  fontFamily: 'inherit',
  outline: 'none',
  cursor: 'pointer',
};

const btnBase = {
  fontFamily: 'inherit',
  borderRadius: '0.5rem',
  border: 'none',
  cursor: 'pointer',
  fontWeight: 600,
  fontSize: '0.875rem',
};

// ── Video Card ────────────────────────────────────────────────────────────────

function VideoCard({ video, isFav, onPlay, onToggleFav, select }) {
  const open = () => onPlay(video);
  const dur   = parseDuration(video.duration);
  const views = fmtViews(video.viewCount);
  const ago   = timeAgo(video.publishedAt);

  return (
    <div
      style={{
        background: 'var(--color-surface)',
        border: select && select.checked ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
        borderRadius: '0.75rem',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        cursor: 'pointer',
        transition: 'transform 0.15s, box-shadow 0.15s',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 4px 20px rgba(0,0,0,0.12)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; }}
    >
      <div
        style={{ position: 'relative', aspectRatio: '16/9', background: '#000', overflow: 'hidden' }}
        onClick={open}
      >
        {video.thumbnail && (
          <img src={video.thumbnail} alt={video.title} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
        )}
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.2)' }}>
          <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'rgba(255,255,255,0.9)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="#ef4444"><polygon points="5,3 19,12 5,21"/></svg>
          </div>
        </div>
        {select && select.on && (
          <input type="checkbox" checked={!!select.checked} onChange={select.onToggle} onClick={(e) => e.stopPropagation()} aria-label={`Select ${video.title}`}
            style={{ position: 'absolute', top: 8, right: 8, width: 20, height: 20, cursor: 'pointer', zIndex: 2 }} />
        )}
        <TranscriptSavedLabel videoId={video.id} />
        {dur && (
          <span style={{ position: 'absolute', bottom: 6, right: 6, background: 'rgba(0,0,0,0.8)', color: '#fff', fontSize: '0.7rem', fontWeight: 600, padding: '1px 5px', borderRadius: 4 }}>
            {dur}
          </span>
        )}
      </div>

      <div style={{ padding: '0.6rem 0.75rem', flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <p style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text)', lineHeight: 1.3, margin: 0 }} onClick={open} title={video.title}>
          {video.title.length > 80 ? video.title.slice(0, 80) + '…' : video.title}
        </p>
        <p style={{ fontSize: '0.7rem', color: 'var(--color-muted)', margin: 0 }}>{video.channel}</p>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
          <span style={{ fontSize: '0.65rem', color: 'var(--color-muted)' }}>
            {[views, ago].filter(Boolean).join(' · ')}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tooltip text={isFav ? 'Remove from favourites' : 'Save to favourites'}>
              <button
                onClick={(e) => { e.stopPropagation(); onToggleFav(video); }}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, color: isFav ? '#ef4444' : 'var(--color-muted)' }}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill={isFav ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                  <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                </svg>
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Favourites row ────────────────────────────────────────────────────────────

function FavCard({ fav, hit, noteId, select, onPlay, onLabels, onNote, onPickCategory, onPickTag }) {
  const dur     = parseDuration(fav.duration);
  const views   = fmtViews(fav.viewCount || fav.view_count);
  const videoId = fav.videoId || fav.video_id;

  const playable = {
    id:          videoId,
    title:       fav.title,
    channel:     fav.channel,
    thumbnail:   fav.thumbnail,
    duration:    fav.duration,
    viewCount:   fav.viewCount || fav.view_count,
    publishedAt: fav.publishedAt || fav.published_at,
  };

  const open = () => onPlay(playable);

  return (
    <div style={{ display: 'flex', gap: '0.75rem', padding: '0.6rem', borderRadius: '0.5rem', border: select && select.checked ? '2px solid var(--color-primary)' : '1px solid var(--color-border)', background: 'var(--color-surface)', alignItems: 'center' }}>
      {select && select.on && (
        <input type="checkbox" checked={!!select.checked} onChange={select.onToggle} aria-label={`Select ${fav.title}`} style={{ width: 20, height: 20, cursor: 'pointer', flexShrink: 0 }} />
      )}
      <div onClick={open} style={{ position: 'relative', flexShrink: 0, width: 112, height: 63, borderRadius: 6, overflow: 'hidden', background: '#000', cursor: 'pointer' }}>
        {fav.thumbnail && <img src={fav.thumbnail} alt={fav.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
        <TranscriptSavedLabel videoId={videoId} style={{ top: 3, left: 3, fontSize: '0.55rem', padding: '0 4px' }} />
        {dur && (
          <span style={{ position: 'absolute', bottom: 3, right: 4, background: 'rgba(0,0,0,0.8)', color: '#fff', fontSize: '0.65rem', fontWeight: 600, padding: '1px 4px', borderRadius: 3 }}>
            {dur}
          </span>
        )}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <p onClick={open} style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text)', margin: 0, cursor: 'pointer' }}>
          {fav.title.length > 90 ? fav.title.slice(0, 90) + '…' : fav.title}
        </p>
        <p style={{ fontSize: '0.7rem', color: 'var(--color-muted)', margin: '2px 0 0' }}>
          {fav.channel}{views ? ` · ${views}` : ''}
        </p>
        {hit && hit.text && (
          <p style={{ fontSize: '0.7rem', color: 'var(--color-text)', margin: '4px 0 0', fontStyle: 'italic' }}>
            In the transcript{hit.at != null ? ` at ${formatTime(hit.at)}` : ''}: “{hit.text}”
          </p>
        )}
        {(fav.category || (fav.tags && fav.tags.length > 0)) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}>
            {fav.category && (
              <Tooltip text="Show only videos in this category.">
                <button type="button" onClick={() => onPickCategory(fav.category)} style={{ fontFamily: 'inherit', cursor: 'pointer', fontSize: '0.65rem', fontWeight: 700, padding: '1px 7px', borderRadius: 999, border: '1px solid var(--color-primary)', background: 'var(--color-bg)', color: 'var(--color-primary)' }}>
                  {fav.category}
                </button>
              </Tooltip>
            )}
            {(fav.tags || []).map((t) => (
              <button key={t} type="button" onClick={() => onPickTag(t)} style={{ fontFamily: 'inherit', cursor: 'pointer', fontSize: '0.65rem', padding: '1px 7px', borderRadius: 999, border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-muted)' }}>
                #{t}
              </button>
            ))}
          </div>
        )}
      </div>
      <Tooltip text="Give this video a category and tags, so you can group, filter and search your favourites.">
        <button onClick={() => onLabels(videoId)} style={{ ...btnBase, fontSize: '0.72rem', padding: '0.3rem 0.6rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)', flexShrink: 0 }}>
          Category &amp; tags
        </button>
      </Tooltip>
      <Tooltip text={noteId ? 'A note for this video already exists. Open it in Notes.' : 'Create a note in Notes about this video: its link and details, category and tags, main points if written, and the transcript.'}>
        <button onClick={() => onNote(playable)} style={{ ...btnBase, fontSize: '0.72rem', padding: '0.3rem 0.6rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: noteId ? 'var(--color-primary)' : 'var(--color-muted)', flexShrink: 0 }}>
          {noteId ? 'Open note' : 'Create note'}
        </button>
      </Tooltip>
    </div>
  );
}

// A small speaker button for a heading: reads that text aloud with the browser's own voice (free, no server). Pressing it again stops it.
function ListenButton({ id, text, speaker, playing, setPlaying, label }) {
  const getIcon = useIcon();
  if (!speaker.supported) return null;
  const on = playing === id && speaker.speaking;
  return (
    <Tooltip text={on ? `Stop reading the ${label} aloud.` : `Hear the ${label} read aloud.`}>
      <button
        type="button"
        aria-label={on ? `Stop reading the ${label}` : `Read the ${label} aloud`}
        aria-pressed={on}
        onClick={() => {
          if (on) { speaker.cancel(); setPlaying(null); return; }
          setPlaying(id);
          speaker.speak(toSpeakable(text), () => setPlaying(null));
        }}
        className="hover:opacity-70"
        style={{ fontFamily: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: '0.5rem', border: '1px solid var(--color-border)', background: on ? 'var(--color-primary)' : 'var(--color-bg)', color: on ? '#fff' : 'var(--color-muted)', transition: 'opacity 200ms' }}
      >
        {getIcon(on ? 'stop-circle' : 'volume-2', { size: 14 })}
      </button>
    </Tooltip>
  );
}

// ── Transcript panel ──────────────────────────────────────────────────────────

function TranscriptPanel({ video, onClose, onSeek }) {
  const addToast = useToastStore((s) => s.addToast);
  const [loading, setLoading] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [error, setError] = useState('');
  const [transcript, setTranscript] = useState('');
  const [summary, setSummary] = useState('');
  const [showSummary, setShowSummary] = useState(false);
  const [languages, setLanguages] = useState([]);
  const [languageCode, setLanguageCode] = useState('');
  const [segments, setSegments] = useState([]);
  const [showTimes, setShowTimes] = useState(false);
  const [source, setSource] = useState('captions'); // 'ai' when the saved transcript was written by AI
  const [canGenerate, setCanGenerate] = useState(false);
  const [showAi, setShowAi] = useState(false);
  const speaker = useSpeaker();
  const [playing, setPlaying] = useState(null); // which block is being read aloud: 'summary' | 'points'
  const [points, setPoints] = useState(null); // the bullet list of main points Gemini wrote, saved with the transcript
  const [pointsBusy, setPointsBusy] = useState(false);
  const [pointsError, setPointsError] = useState('');
  const [pointsNote, setPointsNote] = useState('');

  async function writePoints(refresh) {
    setPointsBusy(true); setPointsError('');
    try {
      const res = await api.post('/api/youtube/main-points', { videoId: video.id, languageCode: languageCode || undefined, refresh: !!refresh });
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || 'Could not write the main points.');
      setPoints(data.points || null);
      setPointsNote(data.truncated ? 'The video is very long, so these cover the first part of it.' : '');
    } catch (err) {
      setPointsError(err.message || 'Could not write the main points.');
    } finally {
      setPointsBusy(false);
    }
  }

  async function loadTranscript(summarize, langOverride) {
    if (summarize) setSummarizing(true); else setLoading(true);
    setError('');
    try {
      const data = await api.post('/api/youtube/transcript', {
        videoId: video.id,
        summarize,
        languageCode: langOverride ?? languageCode ?? undefined,
      }).then(r => r.json());
      setCanGenerate(!!data.error && !!data.canGenerate);
      if (data.error) throw new Error(data.error);
      setSource(data.source || 'captions');
      setTranscript(data.transcript || '');
      setSegments(Array.isArray(data.segments) ? data.segments : []);
      if (data.summary) { setSummary(data.summary); setShowSummary(true); }
      else if (!summarize) { setSummary(''); setShowSummary(false); }
    } catch (err) {
      setError(err.message || 'Could not load the transcript.');
    } finally {
      setLoading(false);
      setSummarizing(false);
    }
  }

  useEffect(() => {
    loadTranscript(false);
    api.get(`/api/youtube/main-points/${video.id}`).then(r => r.json()).then((data) => {
      if (Array.isArray(data.points)) { setPoints(data.points); setPointsNote(data.truncated ? 'The video is very long, so these cover the first part of it.' : ''); }
    }).catch(() => {});
    api.get(`/api/youtube/transcript-languages/${video.id}`).then(r => r.json()).then((data) => {
      const langs = Array.isArray(data.languages) ? data.languages : [];
      setLanguages(langs);
      const def = langs.find((l) => l.isDefault) || langs[0];
      if (def) setLanguageCode(def.languageCode);
    }).catch(() => {});
  }, [video.id]);

  function changeLanguage(code) {
    setLanguageCode(code);
    loadTranscript(false, code);
  }

  async function removeAiTranscript() {
    try {
      await api.delete(`/api/youtube/ai-transcript/${video.id}`);
      document.dispatchEvent(new CustomEvent(TRANSCRIPTS_CHANGED));
      setSource('captions'); setSummary(''); setShowSummary(false); setSegments([]); setShowTimes(false); setPoints(null);
      loadTranscript(false);
    } catch (_) { addToast('Could not delete it.', 'error'); }
  }

  function copyText(text) {
    navigator.clipboard?.writeText(text).then(
      () => addToast('Copied to clipboard.', 'success'),
      () => addToast('Could not copy.', 'error')
    );
  }

  return (
    <>
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem', width: '100%', maxWidth: 640, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '0.9rem 1.1rem', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)', flex: 1, minWidth: 0 }}>{video.title}</p>
          <Tooltip text="Close this panel.">
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem' }}>✕</button>
          </Tooltip>
        </div>

        <div style={{ padding: '0.75rem 1.1rem', display: 'flex', gap: '0.5rem', borderBottom: '1px solid var(--color-border)', flexWrap: 'wrap' }}>
          {languages.length > 1 && (
            <Tooltip text="Choose which caption language to fetch the transcript in.">
              <select
                value={languageCode}
                onChange={(e) => changeLanguage(e.target.value)}
                disabled={loading}
                style={{ ...selectStyle, padding: '0.3rem 0.5rem', fontSize: '0.75rem' }}
              >
                {languages.map((l) => <option key={l.languageCode} value={l.languageCode}>{l.name}</option>)}
              </select>
            </Tooltip>
          )}
          <Tooltip text="Show the full transcript text.">
            <button
              onClick={() => setShowSummary(false)}
              disabled={loading}
              style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: !showSummary ? 'var(--color-primary)' : 'var(--color-bg)', color: !showSummary ? '#fff' : 'var(--color-muted)', border: '1px solid var(--color-border)' }}
            >
              Transcript
            </button>
          </Tooltip>
          <Tooltip text="Ask the AI for a short summary of this transcript instead of the full text.">
            <button
              onClick={() => summary ? setShowSummary(true) : loadTranscript(true)}
              disabled={loading || summarizing || !transcript}
              style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: showSummary ? 'var(--color-primary)' : 'var(--color-bg)', color: showSummary ? '#fff' : 'var(--color-muted)', border: '1px solid var(--color-border)', opacity: (loading || summarizing || !transcript) ? 0.6 : 1 }}
            >
              {summarizing ? 'Summarizing…' : 'Summarize'}
            </button>
          </Tooltip>
          {segments.length > 0 && (
            <Tooltip text={onSeek ? 'Show the transcript line by line with the time each line is said. Click a time to jump the video to it.' : 'Show the transcript line by line with the time each line is said.'}>
              <button
                onClick={() => { setShowSummary(false); setShowTimes((v) => !v); }}
                disabled={loading}
                style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: showTimes && !showSummary ? 'var(--color-primary)' : 'var(--color-bg)', color: showTimes && !showSummary ? '#fff' : 'var(--color-muted)', border: '1px solid var(--color-border)' }}
              >
                Timestamps
              </button>
            </Tooltip>
          )}
          <Tooltip text={points ? 'Gemini has already listed the main points. They are saved below the transcript. Press to write them again.' : "Ask Google's Gemini AI for a bullet list of the main points of this video, written from the transcript. It is saved below the transcript."}>
            <button
              onClick={() => writePoints(!!points)}
              disabled={loading || pointsBusy || !transcript}
              style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)', opacity: (loading || pointsBusy || !transcript) ? 0.6 : 1 }}
            >
              {pointsBusy ? 'Asking Gemini…' : points ? 'Main points again' : 'Main points'}
            </button>
          </Tooltip>
          {source === 'ai' && !loading && (
            <Tooltip text="This transcript was written by AI from the video's sound and is saved with the video. Delete it to go back to having none.">
              <button onClick={removeAiTranscript} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                AI transcript · Delete
              </button>
            </Tooltip>
          )}
          <Tooltip text={showSummary ? 'Copy the summary to your clipboard.' : showTimes && segments.length > 0 ? 'Copy the transcript to your clipboard, one line at a time with the time at the start of each line.' : 'Copy the transcript to your clipboard as tidy paragraphs.'}>
            <button
              onClick={() => copyText(showSummary ? summary : transcriptCopyText(segments, transcript, { times: showTimes }))}
              disabled={loading || (!transcript && !summary)}
              style={{ ...btnBase, marginLeft: 'auto', padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}
            >
              {showSummary ? 'Copy summary' : 'Copy transcript'}
            </button>
          </Tooltip>
        </div>

        <div style={{ padding: '1rem 1.1rem', overflowY: 'auto', flex: 1 }}>
          {loading && <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem' }}>Fetching transcript…</p>}
          {!loading && error && <p style={{ color: '#b91c1c', fontSize: '0.85rem' }}>{error}</p>}
          {!loading && error && canGenerate && <Tooltip text="Have Google's Gemini AI listen to this video and write a transcript. It shows the cost and waiting time first and does nothing until you agree.">
            <button onClick={() => setShowAi(true)} style={{ fontFamily: 'inherit', cursor: 'pointer', fontWeight: 600, fontSize: '0.8rem', padding: '0.45rem 0.9rem', borderRadius: '0.5rem', border: '1px solid var(--color-primary)', background: 'var(--color-bg)', color: 'var(--color-primary)', marginTop: '0.5rem' }}>
              Generate a transcript with AI…
            </button>
              </Tooltip>}

          {!loading && !error && !showSummary && transcript && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem' }}>
              <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text)' }}>Transcript</h3>
              <ListenButton id="transcript" label="transcript" text={transcript} speaker={speaker} playing={playing} setPlaying={setPlaying} />
            </div>
          )}
          {!loading && !error && showTimes && !showSummary && segments.length > 0 && (
            <div style={{ fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--color-text)' }}>
              {segments.map((seg, i) => (
                <p key={i} style={{ margin: '0 0 0.25rem' }}>
                  {onSeek ? (
                    <button
                      type="button"
                      onClick={() => { onSeek(seg.start); onClose(); }}
                      style={{ fontFamily: 'inherit', fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-primary)', background: 'none', border: 'none', cursor: 'pointer', padding: '0 0.5rem 0 0', textDecoration: 'underline' }}
                    >
                      {formatTime(seg.start)}
                    </button>
                  ) : (
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-primary)', paddingRight: '0.5rem' }}>{formatTime(seg.start)}</span>
                  )}
                  {seg.text}
                </p>
              ))}
            </div>
          )}
          {!loading && !error && !showSummary && !showTimes && segments.length > 0 && (
            <div style={{ fontSize: '0.85rem', lineHeight: 1.65, color: 'var(--color-text)' }}>
              {transcriptParagraphs(segments).map((para, i) => (
                <p key={i} style={{ margin: '0 0 0.9rem' }}>{para.text}</p>
              ))}
            </div>
          )}
          {!loading && !error && showSummary && summary && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem' }}>
              <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text)' }}>Summary</h3>
              <ListenButton id="summary" label="summary" text={summary} speaker={speaker} playing={playing} setPlaying={setPlaying} />
            </div>
          )}
          {!loading && !error && (showSummary || segments.length === 0) && (
            <p style={{ whiteSpace: 'pre-wrap', fontSize: '0.82rem', lineHeight: 1.55, color: 'var(--color-text)', margin: 0 }}>
              {showSummary ? summary : transcript}
            </p>
          )}

          {!loading && !error && (points || pointsBusy || pointsError) && (
            <section aria-label="Main points" style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem' }}>
                <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text)' }}>Main points</h3>
                {points && <ListenButton id="points" label="main points" text={points.map((pt) => String(pt).replace(/[.\s]+$/, '')).join('. ')} speaker={speaker} playing={playing} setPlaying={setPlaying} />}
                <span style={{ flex: 1 }} />
                {points && (
                  <Tooltip text="Copy the main points to your clipboard as a bullet list.">
                    <button onClick={() => copyText(pointsCopyText(points))} style={{ ...btnBase, padding: '0.3rem 0.65rem', fontSize: '0.72rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                      Copy points
                    </button>
                  </Tooltip>
                )}
              </div>
              {pointsBusy && <p style={{ margin: 0, color: 'var(--color-muted)', fontSize: '0.82rem' }}>Gemini is reading the transcript…</p>}
              {!pointsBusy && pointsError && <p style={{ margin: 0, color: '#b91c1c', fontSize: '0.82rem' }}>{pointsError}</p>}
              {!pointsBusy && points && (
                <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.85rem', lineHeight: 1.6, color: 'var(--color-text)' }}>
                  {points.map((pt, i) => {
                    const { lead, rest } = splitPoint(pt);
                    return (
                      <li key={i} style={{ marginBottom: '0.45rem' }}>
                        {lead && <strong>{lead}: </strong>}{rest}
                      </li>
                    );
                  })}
                </ul>
              )}
              {!pointsBusy && points && <p style={{ margin: '0.6rem 0 0', fontSize: '0.72rem', color: 'var(--color-muted)' }}>Written by Gemini from the transcript above and saved with it.{pointsNote ? ` ${pointsNote}` : ''}</p>}
            </section>
          )}
        </div>
      </div>
    </div>
    {showAi && <AiTranscriptDialog video={video} onClose={() => setShowAi(false)} onDone={() => loadTranscript(false)} />}
    </>
  );
}

// ── Comments panel ────────────────────────────────────────────────────────────

function CommentsPanel({ video, onClose }) {
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');
  const [comments, setComments] = useState([]);
  const [nextPageToken, setNextPageToken] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);

  async function load(pageToken) {
    if (pageToken) setLoadingMore(true); else setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (pageToken) params.set('pageToken', pageToken);
      const data = await api.get(`/api/youtube/comments/${video.id}?${params}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setComments((prev) => pageToken ? [...prev, ...(data.comments || [])] : (data.comments || []));
      setNextPageToken(data.nextPageToken || null);
    } catch (err) {
      setError(err.message || 'Could not load comments.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  useEffect(() => { load(null); }, [video.id]);

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem', width: '100%', maxWidth: 640, maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '0.9rem 1.1rem', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)', flex: 1, minWidth: 0 }}>Comments — {video.title}</p>
          <Tooltip text="Close this panel.">
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', fontSize: '1rem' }}>✕</button>
          </Tooltip>
        </div>
        <div style={{ padding: '1rem 1.1rem', overflowY: 'auto', flex: 1 }}>
          {loading && <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem' }}>Loading comments…</p>}
          {!loading && error && <p style={{ color: '#b91c1c', fontSize: '0.85rem' }}>{error}</p>}
          {!loading && !error && comments.length === 0 && (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem' }}>No comments found.</p>
          )}
          {!loading && !error && comments.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {comments.map((c) => (
                <div key={c.id} style={{ display: 'flex', gap: '0.6rem' }}>
                  {c.authorImage && <img src={c.authorImage} alt={c.author} style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0 }} />}
                  <div style={{ minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: '0.75rem', fontWeight: 700, color: 'var(--color-text)' }}>
                      {c.author} <span style={{ fontWeight: 400, color: 'var(--color-muted)' }}>· {timeAgo(c.publishedAt)}{c.likeCount ? ` · ${c.likeCount} likes` : ''}</span>
                    </p>
                    <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: 'var(--color-text)', whiteSpace: 'pre-wrap' }}>{c.text}</p>
                  </div>
                </div>
              ))}
              {nextPageToken && (
                <Tooltip text="Load the next page of comments.">
                  <button
                    onClick={() => load(nextPageToken)}
                    disabled={loadingMore}
                    style={{ ...btnBase, alignSelf: 'center', padding: '0.35rem 0.9rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}
                  >
                    {loadingMore ? 'Loading…' : 'Load more'}
                  </button>
                </Tooltip>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Video Modal ───────────────────────────────────────────────────────────────

function VideoModal({ video, isFav, noteId, onClose, onToggleFav, onMoreFromChannel, isFollowing, onToggleFollow, onLabels, onNote }) {
  const savedTranscripts = React.useContext(TranscriptsContext);
  const [showTranscript, setShowTranscript] = useState(false);
  const [showComments, setShowComments]     = useState(false);
  const [showStudy, setShowStudy]           = useState(false);
  const [showChapters, setShowChapters]     = useState(false);
  const [showDownload, setShowDownload]     = useState(false);
  const [startAt, setStartAt]               = useState(0); // seconds; changing it reloads the player at that moment

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    api.post('/api/youtube/watch-history', {
      videoId:     video.id,
      title:       video.title,
      channel:     video.channel,
      thumbnail:   video.thumbnail,
      duration:    video.duration,
      viewCount:   video.viewCount,
      publishedAt: video.publishedAt,
    }).catch(() => {});
  }, [video.id]);

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--color-surface)', borderRadius: '1rem', overflow: 'hidden', width: '100%', maxWidth: 900, maxHeight: '96vh', overflowY: 'auto', boxShadow: '0 25px 60px rgba(0,0,0,0.5)' }}>
        <div style={{ position: 'relative', aspectRatio: '16/9', background: '#000' }}>
          <iframe
            key={startAt}
            src={embedSrc(video.id, startAt)}
            title={video.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 'none' }}
          />
        </div>
        {/* Title and details on their own line, the buttons below it: with a dozen buttons they filled the row and squeezed the title to a sliver */}
        <div style={{ padding: '0.75rem 1rem', display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '0.6rem' }}>
          <div style={{ minWidth: 0 }}>
            <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text)', margin: 0, lineHeight: 1.3 }}>{video.title}</p>
            <p style={{ fontSize: '0.75rem', color: 'var(--color-muted)', margin: '3px 0 0' }}>
              {video.channel}{video.viewCount ? ` · ${fmtViews(video.viewCount)}` : ''}
              {savedTranscripts.has(video.id) && <span title="An AI-written transcript is saved with this video." style={{ marginLeft: 8, background: 'var(--color-primary)', color: '#fff', fontSize: '0.65rem', fontWeight: 700, padding: '1px 6px', borderRadius: 4 }}>Transcript saved</span>}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-start' }}>
            <Tooltip text="AI notes on this video (summary, key points, chapters, things to do), clickable times, a button to save them to Notes, and a place to ask the video questions.">
              <button onClick={() => setShowStudy((v) => !v)} aria-expanded={showStudy} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: showStudy ? 'var(--color-primary)' : 'var(--color-bg)', border: '1px solid var(--color-border)', color: showStudy ? '#fff' : 'var(--color-muted)' }}>
                Insights &amp; Ask
              </button>
            </Tooltip>
            <Tooltip text="Fetch the caption transcript for this video, or an AI summary of it.">
              <button onClick={() => setShowTranscript(true)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                Transcript
              </button>
            </Tooltip>
            <Tooltip text="See this video's top-level public comments.">
              <button onClick={() => setShowComments(true)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                Comments
              </button>
            </Tooltip>
            <Tooltip text="The video's own chapters (from its description, or YouTube's automatic ones). Click one to jump there. Free, and no captions needed.">
              <button onClick={() => setShowChapters((v) => !v)} aria-expanded={showChapters} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: showChapters ? 'var(--color-primary)' : 'var(--color-bg)', border: '1px solid var(--color-border)', color: showChapters ? '#fff' : 'var(--color-muted)' }}>
                Chapters
              </button>
            </Tooltip>
            <Tooltip text="Save this video, or just its sound, to your computer. Only for videos you may download: your own, Creative Commons, or with the owner's permission.">
              <button onClick={() => setShowDownload(true)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                Download
              </button>
            </Tooltip>
            {video.channelId && onMoreFromChannel && (
              <Tooltip text="See other videos from this same channel.">
                <button onClick={() => onMoreFromChannel(video)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                  More from this channel
                </button>
              </Tooltip>
            )}
            {video.channelId && onToggleFollow && (
              <Tooltip text={isFollowing ? 'Stop following this channel.' : 'Follow this channel: its new videos will show on the Following tab and in Needs attention.'}>
                <button onClick={() => onToggleFollow(video)} aria-pressed={!!isFollowing} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: isFollowing ? 'var(--color-primary)' : 'var(--color-bg)', border: '1px solid var(--color-border)', color: isFollowing ? '#fff' : 'var(--color-muted)' }}>
                  {isFollowing ? '✓ Following' : '+ Follow channel'}
                </button>
              </Tooltip>
            )}
            <Tooltip text={isFav ? 'Remove this video from your saved favourites.' : 'Save this video to your favourites for quick access later.'}>
              <button onClick={() => onToggleFav(video)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: isFav ? '#fee2e2' : 'var(--color-bg)', border: `1px solid ${isFav ? '#fca5a5' : 'var(--color-border)'}`, color: isFav ? '#ef4444' : 'var(--color-muted)' }}>
                {isFav ? '♥ Saved' : '♡ Save'}
              </button>
            </Tooltip>
            {isFav && onLabels && (
              <Tooltip text="Give this saved video a category and tags.">
                <button onClick={() => onLabels(video.id)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                  Category &amp; tags
                </button>
              </Tooltip>
            )}
            {onNote && (
              <Tooltip text={noteId ? 'A note for this video already exists. Open it in Notes.' : 'Create a note in Notes about this video: its link and details, category and tags if saved, main points if written, and the transcript.'}>
                <button onClick={() => onNote(video)} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: noteId ? 'var(--color-primary)' : 'var(--color-muted)' }}>
                  {noteId ? 'Open note' : 'Create note'}
                </button>
              </Tooltip>
            )}
            <Tooltip text="Open this video directly on YouTube in a new tab.">
              <a href={youtubeUrl(video.id)} target="_blank" rel="noopener noreferrer" style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: '#ef4444', color: '#fff', textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}>
                Open on YouTube
              </a>
            </Tooltip>
            <Tooltip text="Close this preview.">
              <button onClick={onClose} style={{ ...btnBase, padding: '0.35rem 0.75rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                Close
              </button>
            </Tooltip>
          </div>
        </div>
        {showChapters && <ChaptersPanel video={video} onSeek={(sec) => setStartAt(Math.max(1, sec))} />}
        {showStudy && <VideoStudyPanel video={video} onSeek={(sec) => setStartAt(Math.max(1, sec))} onClose={() => setShowStudy(false)} />}
      </div>
      {showDownload && <DownloadDialog video={video} onClose={() => setShowDownload(false)} />}
      {showTranscript && <TranscriptPanel video={video} onClose={() => setShowTranscript(false)} onSeek={(sec) => setStartAt(Math.max(1, sec))} />}
      {showComments && <CommentsPanel video={video} onClose={() => setShowComments(false)} />}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function YoutubePage() {
  const { user } = useAuthStore();
  const isAdmin  = user?.isAdmin;
  const addToast = useToastStore((s) => s.addToast);
  const [featureAccess, setFeatureAccess] = useState({ ...DEFAULT_FEATURE_ACCESS });
  const canUse = isAdmin || featureAccess.youtube !== false;

  const { isSTTAvailable, isListening, transcript, interimText, startListening, stopListening } = useVoice();
  const prevTranscriptRef = useRef('');

  const [tab, setTab] = useState('search');

  const [query,        setQuery]        = useState('');
  const [order,        setOrder]        = useState('relevance');
  const [duration,     setDuration]     = useState('any');
  const [publishedKey, setPublishedKey] = useState('');
  const [liveOnly,     setLiveOnly]     = useState(false);
  const [parsing,      setParsing]      = useState(false);
  const [interpreted,  setInterpreted]  = useState(null); // { q, order, duration, publishedKey, reasoning }
  const [loading,      setLoading]      = useState(false);
  const [error,        setError]        = useState('');
  const [videos,       setVideos]       = useState([]);
  const [totalResults, setTotalResults] = useState(0);
  const [lastSearch,   setLastSearch]   = useState(null); // the exact params of the shown results, so "Load more" asks for the next page of the same search
  const [nextPage,     setNextPage]     = useState(null);
  const [loadingMore,  setLoadingMore]  = useState(false);
  const [saveListOpen, setSaveListOpen] = useState(false);

  const [favs,    setFavs]    = useState([]);
  const [favSet,  setFavSet]  = useState(new Set());
  const [history, setHistory] = useState([]);
  const [watchHistory, setWatchHistory] = useState([]);
  const [showWatchHistory, setShowWatchHistory] = useState(false);

  const [activeVideo, setActiveVideo] = useState(null);

  // Channel view — "More from this channel" swaps the results grid to a channel feed
  const [channelView,  setChannelView]  = useState(null); // { channelId, channelName }
  const [channelVideos, setChannelVideos] = useState([]);
  const [channelLoading, setChannelLoading] = useState(false);

  // Playlist view — open a playlist URL/id as an ordered set, same grid + back affordance
  const [playlistInput,   setPlaylistInput]   = useState('');
  const [playlistView,    setPlaylistView]    = useState(null); // { title }
  const [playlistVideos,  setPlaylistVideos]  = useState([]);
  const [playlistLoading, setPlaylistLoading] = useState(false);

  // Saved lists
  const [lists,        setLists]        = useState([]);
  const [openList,     setOpenList]     = useState(null); // { id, title, videos }
  const [listLoading,  setListLoading]  = useState(false);

  // How much of today's YouTube allowance is left (shown only when it is getting low)
  const [quota, setQuota] = useState(null);

  // A video that was new on the Following tab stops being new once it is opened
  useEffect(() => {
    if (!activeVideo || !followNew.some((v) => v.id === activeVideo.id)) return;
    setFollowNew((list) => list.filter((v) => v.id !== activeVideo.id));
    api.post('/api/youtube/follows/seen', { videoIds: [activeVideo.id] }).then(() => loadFollows()).catch(() => {});
  }, [activeVideo && activeVideo.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Videos that have an AI-written transcript saved (labels on cards and in the watch window)
  const [aiSaved, setAiSaved] = useState(() => new Set());
  function loadAiSaved() {
    api.get('/api/youtube/ai-transcripts').then((r) => r.json()).then((d) => setAiSaved(new Set(Array.isArray(d.videoIds) ? d.videoIds : []))).catch(() => {});
  }
  useEffect(() => {
    loadAiSaved();
    document.addEventListener(TRANSCRIPTS_CHANGED, loadAiSaved);
    return () => document.removeEventListener(TRANSCRIPTS_CHANGED, loadAiSaved);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Following: channels and searches whose new videos are looked for in the background
  const [follows, setFollows] = useState([]);
  const [followNew, setFollowNew] = useState([]);
  const [followLimits, setFollowLimits] = useState({ channel: 30, search: 5 });
  const [followChecking, setFollowChecking] = useState(false);

  // Help: the (i) box (opens once), the guided tour (also from Settings -> Tours: /youtube?tour=1) and the guide chat's Open buttons
  const info = useToolInfoModal('vault_youtube_info_seen');
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (params.get('tab') === 'following') setTab('following');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (params.get('tour')) {
      const next = new URLSearchParams(params); next.delete('tour');
      setParams(next, { replace: true });
      setTimeout(startYoutubeTour, 300);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const startTour = () => {
    try { localStorage.removeItem(YT_TOUR_KEY); } catch (_) { /* ignore */ }
    startYoutubeTour();
  };
  const openToolById = (id) => {
    const target = GUIDE_TOOLS.find((t) => t.id === id);
    const area = target ? target.tool : id;
    // the watch window only exists once a video is open, so its controls scroll to the results
    const el = document.querySelector(`[data-guide="${area}"]`) || document.querySelector('[data-guide="browse-tabs"]');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    api.get('/api/settings/feature-access').then(r => r.json()).then(data => {
      if (data?.flags && typeof data.flags === 'object') {
        setFeatureAccess({ ...DEFAULT_FEATURE_ACCESS, ...data.flags });
      }
    }).catch(() => {});
    loadFavs();
    loadHistory();
    loadLists();
    loadWatchHistory();
    loadFollows();
    refreshQuota();
  }, []);

  // When mic finishes, populate query and auto-search
  useEffect(() => {
    if (transcript && transcript !== prevTranscriptRef.current) {
      prevTranscriptRef.current = transcript;
      setQuery(transcript);
      runSearch(transcript);
    }
  }, [transcript]);

  const [favSearch, setFavSearch] = useState('');
  const [favCategory, setFavCategory] = useState('');
  const [favTags, setFavTags] = useState([]);
  const [favGroup, setFavGroup] = useState('category');
  const [captionHits, setCaptionHits] = useState({});
  const [justSaved, setJustSaved] = useState(false);
  const navigate = useNavigate();
  const resultsSel = useSelection();
  const favSel = useSelection();
  const watchSel = useSelection();
  const historySel = useSelection();
  const listSel = useSelection();
  const followSel = useSelection();
  const followNewSel = useSelection();
  const [videoNotes, setVideoNotes] = useState({}); // { videoId: noteId } for videos that already have a note
  const selProps = (sel, id) => (sel.mode ? { on: true, checked: sel.has(id), onToggle: () => sel.toggle(id) } : null);
  const [labelsFor, setLabelsFor] = useState(null); // the videoId whose category and tags are being edited
  const labelInfo = collectLabels(favs);

  useEffect(() => {
    api.get('/api/youtube/video-notes').then((r) => r.json()).then((d) => setVideoNotes((d && d.notes) || {})).catch(() => {});
  }, []);

  // ticks cleared when the favourites list is filtered, so "Delete selected" never touches something that is hidden
  useEffect(() => { favSel.clear(); }, [favSearch, favCategory, favTags, favGroup]);
  useEffect(() => { listSel.stop(); followSel.stop(); followNewSel.stop(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Search the kept transcripts of the favourites as the person types (after a short pause).
  useEffect(() => {
    const q = favSearch.trim();
    if (q.length < 3) { setCaptionHits({}); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      api.get(`/api/youtube/favourites/search?q=${encodeURIComponent(q)}`).then((r) => r.json()).then((d) => {
        if (!live) return;
        const map = {};
        for (const h of Array.isArray(d.hits) ? d.hits : []) map[h.videoId] = h;
        setCaptionHits(map);
      }).catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [favSearch]);
  const favById = (id) => favs.find((f) => (f.videoId || f.video_id) === id);

  async function saveLabels(labels) {
    const id = labelsFor;
    try {
      const res = await api.patch(`/api/youtube/favourites/${id}`, labels);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save the labels.');
      setFavs((list) => list.map((f) => ((f.videoId || f.video_id) === id ? { ...f, category: data.category, tags: data.tags } : f)));
      addToast(labelsFor && justSaved ? 'Saved with its category and tags.' : 'Saved.', 'success');
    } catch (err) {
      addToast(err.message || 'Could not save the labels.', 'error');
      throw err;
    }
  }

  // A new note in Notes about a video: the text (details, labels, main points, transcript) comes from the server with no AI; the labels go on the note as tags.
  async function createNoteFromFav(video) {
    if (videoNotes[video.id]) { navigate(noteHref(videoNotes[video.id])); return; } // already made: go to it
    try {
      addToast('Creating the note…', 'info', 2500);
      const draftRes = await api.post('/api/youtube/video-note', {
        videoId: video.id, title: video.title, channel: video.channel, duration: video.duration, publishedAt: video.publishedAt,
      });
      const draft = await draftRes.json();
      if (!draftRes.ok) throw new Error(draft.error || 'Could not prepare the note.');
      const noteRes = await api.post('/api/notes', { title: draft.title, body: draft.body });
      const note = await noteRes.json();
      if (!noteRes.ok) throw new Error(note.error || 'The note could not be saved.');
      setVideoNotes((m) => ({ ...m, [video.id]: note.id }));
      api.put(`/api/youtube/video-notes/${video.id}`, { noteId: note.id }).catch(() => {});
      if (note.title !== draft.title) await api.put(`/api/notes/${note.id}`, { title: draft.title }).catch(() => {}); // the note carries the video's title
      if (draft.tags && draft.tags.length) await api.put(`/api/notes/${note.id}/tags`, { tags: draft.tags }).catch(() => {});
      addToast(draft.hasTranscript ? 'Note created with the transcript.' : 'Note created. No transcript could be read for this video.', 'success', 6000, { label: 'Open note', href: noteHref(note.id) });
    } catch (err) {
      addToast(err.message || 'The note could not be saved.', 'error');
    }
  }

  // Several at once. Results are only what is on screen, so "removing" them hides them from this page and changes nothing saved. Favourites, Lists and Following deletes go to the recycle bin.
  // Returns the bin ids when the delete went to the recycle bin (empty array for deletes that do not), or null when it failed.
  async function bulk(url, body, what) {
    try {
      const res = await api.post(url, body);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Could not ${what}.`);
      return Array.isArray(data.binIds) ? data.binIds : [];
    } catch (err) { addToast(err.message || `Could not ${what}.`, 'error'); return null; }
  }
  async function deleteFavs(ids) {
    const binIdsOf = await bulk('/api/youtube/favourites/bulk-delete', { videoIds: ids }, 'remove them');
    if (!binIdsOf) return;
    const gone = new Set(ids);
    setFavs((f) => f.filter((x) => !gone.has(x.videoId || x.video_id)));
    setFavSet((st) => { const n = new Set(st); ids.forEach((i) => n.delete(i)); return n; });
    offerUndo({ message: `Removed ${ids.length} from your favourites.`, binIds: binIdsOf, after: loadFavs });
  }
  async function deleteWatched(ids) {
    const binIds = await bulk('/api/youtube/watch-history/bulk-delete', { videoIds: ids }, 'delete them');
    if (!binIds) return;
    const gone = new Set(ids);
    setWatchHistory((w) => w.filter((x) => !gone.has(x.videoId)));
    offerUndo({ message: `Removed ${ids.length} from recently watched.`, binIds, after: loadWatchHistory });
  }
  async function deleteSearches(ids) {
    const binIds = await bulk('/api/youtube/history/bulk-delete', { ids }, 'delete them');
    if (!binIds) return;
    const gone = new Set(ids);
    setHistory((h) => h.filter((r) => !gone.has(r.id)));
    offerUndo({ message: ids.length === 1 ? 'Search deleted.' : `${ids.length} searches deleted.`, binIds, after: loadHistory });
  }
  function hideFromResults(ids) {
    const gone = new Set(ids);
    setVideos((v) => v.filter((x) => !gone.has(x.id)));
    setChannelVideos((v) => v.filter((x) => !gone.has(x.id)));
    setPlaylistVideos((v) => v.filter((x) => !gone.has(x.id)));
  }
  function loadFavs() {
    api.get('/api/youtube/favourites').then(r => r.json()).then((rows) => {
      setFavs(Array.isArray(rows) ? rows : []);
      setFavSet(new Set((Array.isArray(rows) ? rows : []).map((r) => r.videoId || r.video_id)));
    }).catch(() => {});
  }

  function loadHistory() {
    api.get('/api/youtube/history').then(r => r.json()).then((rows) => {
      setHistory(Array.isArray(rows) ? rows : []);
    }).catch(() => {});
  }

  function loadLists() {
    api.get('/api/youtube/lists').then(r => r.json()).then((rows) => {
      setLists(Array.isArray(rows) ? rows : []);
    }).catch(() => {});
  }

  function refreshQuota() {
    api.get('/api/youtube/quota').then((r) => r.json()).then((q) => { if (q && typeof q.searchesLeft === 'number') setQuota(q); }).catch(() => {});
  }

  function loadFollows() {
    api.get('/api/youtube/follows').then((r) => r.json()).then((d) => {
      if (Array.isArray(d.follows)) setFollows(d.follows);
      if (d.limits) setFollowLimits(d.limits);
    }).catch(() => {});
    api.get('/api/youtube/follows/new').then((r) => r.json()).then((d) => setFollowNew(Array.isArray(d.videos) ? d.videos : [])).catch(() => {});
  }

  async function followThing(input, doneMessage) {
    try {
      const res = await api.post('/api/youtube/follows', input);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Could not follow that.');
      addToast(doneMessage, 'success');
      loadFollows();
    } catch (err) {
      addToast(err.message || 'Could not follow that.', 'error');
    }
  }

  async function unfollowMany(ids) {
    const binIds = await bulk('/api/youtube/follows/bulk-delete', { ids }, 'unfollow them');
    if (!binIds) return;
    loadFollows();
    offerUndo({ message: ids.length === 1 ? 'Unfollowed.' : `Unfollowed ${ids.length}.`, binIds, after: loadFollows });
  }
  const unfollow = (f) => unfollowMany([f.id]);
  // Ticked new videos are marked as seen (they leave the list; nothing is deleted from YouTube).
  async function dismissNew(ids) {
    try {
      await api.post('/api/youtube/follows/seen', { videoIds: ids });
      const gone = new Set(ids);
      setFollowNew((n) => n.filter((v) => !gone.has(v.id)));
      loadFollows();
    } catch { addToast('Could not mark them as seen.', 'error'); }
  }

  // Follow a channel, or stop following it if it is already followed (used by the watch window and the channel view).
  function toggleFollowChannel(video) {
    if (!video || !video.channelId) return;
    const existing = follows.find((f) => f.kind === 'channel' && f.channelId === video.channelId);
    if (existing) return unfollow(existing);
    return followThing({ kind: 'channel', channelId: video.channelId, channelTitle: video.channel }, `Following ${video.channel || 'this channel'}. New videos will show on the Following tab.`);
  }

  function followCurrentSearch() {
    const q = query.trim();
    if (!q) return;
    return followThing({ kind: 'search', query: q, order: order === 'relevance' ? 'date' : order, duration }, 'Following that search. New videos will show on the Following tab (checked once a day).');
  }

  async function checkFollowsNow() {
    setFollowChecking(true);
    try {
      const res = await api.post('/api/youtube/follows/check', {});
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Could not check just now.');
      setFollowNew(Array.isArray(d.videos) ? d.videos : []);
      loadFollows();
      addToast(d.found > 0 ? `Found ${d.found} new video${d.found === 1 ? '' : 's'}.` : 'Nothing new yet.', 'success');
    } catch (err) {
      addToast(err.message || 'Could not check just now.', 'error');
    } finally {
      setFollowChecking(false);
    }
  }

  function markAllFollowSeen() {
    api.post('/api/youtube/follows/seen', { all: true }).then(() => { setFollowNew([]); loadFollows(); }).catch(() => {});
  }

  function loadWatchHistory() {
    api.get('/api/youtube/watch-history').then(r => r.json()).then((rows) => {
      setWatchHistory(Array.isArray(rows) ? rows : []);
    }).catch(() => {});
  }

  async function openPlaylist(rawInput) {
    const input = (rawInput ?? playlistInput).trim();
    if (!input) return;
    setActiveVideo(null);
    setChannelView(null);
    setPlaylistView({ title: 'Playlist' });
    setPlaylistLoading(true);
    setPlaylistVideos([]);
    setTab('search');
    try {
      const data = await api.get(`/api/youtube/playlist/${encodeURIComponent(input)}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setPlaylistVideos(data.videos ?? []);
    } catch (err) {
      addToast(err.message || 'Could not open this playlist.', 'error');
      setPlaylistView(null);
    } finally {
      setPlaylistLoading(false);
    }
  }

  function backFromPlaylist() {
    setPlaylistView(null);
    setPlaylistVideos([]);
  }

  async function openMoreFromChannel(video) {
    if (!video.channelId) return;
    setActiveVideo(null);
    setPlaylistView(null);
    setPlaylistVideos([]);
    setChannelView({ channelId: video.channelId, channelName: video.channel });
    setChannelLoading(true);
    setChannelVideos([]);
    setTab('search');
    try {
      const data = await api.get(`/api/youtube/channel/${encodeURIComponent(video.channelId)}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setChannelVideos(data.videos ?? []);
    } catch (err) {
      addToast(err.message || 'Could not load this channel.', 'error');
    } finally {
      setChannelLoading(false);
    }
  }

  function backToSearch() {
    setChannelView(null);
    setChannelVideos([]);
  }

  const listSource = () => (channelView ? channelVideos : (playlistView ? playlistVideos : videos));

  async function saveCurrentSearchAsList({ title, purpose }) {
    const res = await api.post('/api/youtube/lists', { title, purpose, videos: listSource() });
    const data = await res.json().catch(() => ({}));
    if (data.error) { addToast(data.error, 'error'); throw new Error(data.error); }
    addToast('Saved as a list.', 'success');
    loadLists();
  }

  async function openSavedList(list) {
    setListLoading(true);
    setOpenList(null);
    try {
      const data = await api.get(`/api/youtube/lists/${list.id}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setOpenList(data);
    } catch (err) {
      addToast(err.message || 'Could not load this list.', 'error');
    } finally {
      setListLoading(false);
    }
  }

  async function deleteSavedLists(ids) {
    const binIds = await bulk('/api/youtube/lists/bulk-delete', { ids }, 'delete them');
    if (!binIds) return;
    const gone = new Set(ids);
    setLists((l) => l.filter((x) => !gone.has(x.id)));
    setOpenList((o) => (o && gone.has(o.id) ? null : o));
    offerUndo({ message: ids.length === 1 ? 'List deleted.' : `${ids.length} lists deleted.`, binIds, after: loadLists });
  }
  const deleteSavedList = (id) => deleteSavedLists([id]);

  async function runSearch(rawInput, overrideParams = null) {
    const input = (rawInput ?? query).trim();
    if (!input) return;

    setLoading(true);
    setError('');
    setVideos([]);
    setNextPage(null);
    setInterpreted(null);

    let searchQ        = input;
    let searchOrder    = order;
    let searchDuration = duration;
    let searchPubKey   = publishedKey;

    if (overrideParams) {
      searchQ        = overrideParams.q;
      searchOrder    = overrideParams.order;
      searchDuration = overrideParams.duration;
      searchPubKey   = overrideParams.publishedKey;
    } else if (looksLikeNLP(input)) {
      setParsing(true);
      try {
        const parsed = await api.post('/api/youtube/parse-query', { input }).then(r => r.json());
        if (!parsed.error) {
          // A filter the words did not mention keeps what the dropdown says (before, "no date found" reset the date to Any time).
          searchQ        = parsed.q;
          if (parsed.order !== 'relevance') searchOrder = parsed.order;
          if (parsed.duration !== 'any') searchDuration = parsed.duration;
          if (parsed.publishedKey) searchPubKey = parsed.publishedKey;
          setQuery(parsed.q);
          setOrder(searchOrder);
          setDuration(searchDuration);
          setPublishedKey(searchPubKey);
          setInterpreted({ ...parsed, order: searchOrder, duration: searchDuration, publishedKey: searchPubKey });
        }
      } catch { /* fall through with raw input */ }
      setParsing(false);
    }

    try {
      const pub = PUBLISHED_AFTER_OPTIONS.find((o) => o.key === searchPubKey);
      const publishedAfter = pub?.getIso ? pub.getIso() : '';
      const params = new URLSearchParams({ q: searchQ, order: searchOrder, duration: searchDuration });
      if (publishedAfter) params.set('publishedAfter', publishedAfter);
      if (searchPubKey) params.set('published', searchPubKey);
      if (liveOnly) params.set('eventType', 'live');

      const data = await api.get(`/api/youtube/search?${params}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setVideos(data.videos ?? []);
      setTotalResults(data.totalResults ?? 0);
      setLastSearch(params.toString());
      setNextPage(data.nextPageToken || null);
      loadHistory();
      refreshQuota();
      setTab('search');
    } catch (err) {
      setError(err.message || 'Search failed');
      refreshQuota();
    } finally {
      setLoading(false);
    }
  }

  async function loadMore() {
    if (!lastSearch || !nextPage || loadingMore) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams(lastSearch);
      params.set('pageToken', nextPage);
      const data = await api.get(`/api/youtube/search?${params}`).then(r => r.json());
      if (data.error) throw new Error(data.error);
      setVideos((prev) => { const seen = new Set(prev.map((v) => v.id)); return [...prev, ...(data.videos ?? []).filter((v) => !seen.has(v.id))]; });
      setNextPage(data.nextPageToken || null);
      refreshQuota();
    } catch (err) {
      addToast(err.message || 'Could not load more videos.', 'error');
      refreshQuota();
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSearch(e) {
    e?.preventDefault();
    await runSearch(query);
  }

  const toggleFav = useCallback(async (video) => {
    const isFav = favSet.has(video.id);
    try {
      if (isFav) {
        await api.delete(`/api/youtube/favourites/${video.id}`);
        setFavSet((s) => { const n = new Set(s); n.delete(video.id); return n; });
        setFavs((f) => f.filter((x) => (x.videoId || x.video_id) !== video.id));
      } else {
        await api.post('/api/youtube/favourites', {
          videoId:     video.id,
          title:       video.title,
          channel:     video.channel,
          thumbnail:   video.thumbnail,
          duration:    video.duration,
          viewCount:   video.viewCount,
          publishedAt: video.publishedAt,
        });
        setFavSet((s) => new Set([...s, video.id]));
        // show it in the list at once, then offer a category and tags (Skip leaves it unlabelled)
        setFavs((f) => [{ videoId: video.id, title: video.title, channel: video.channel, thumbnail: video.thumbnail, duration: video.duration, viewCount: video.viewCount, publishedAt: video.publishedAt, category: '', tags: [] }, ...f.filter((x) => (x.videoId || x.video_id) !== video.id)]);
        setJustSaved(true);
        setLabelsFor(video.id);
        loadFavs();
      }
    } catch (err) {
      addToast(err.message || 'Failed.', 'error');
    }
  }, [favSet, addToast]);

  async function replaySearch(row) {
    const filters = row.filters || {};
    const q   = row.query;
    const ord = filters.order    || 'relevance';
    const dur = filters.duration || 'any';
    // Searches saved before the date key was recorded have only publishedAfter, which cannot be turned back into a choice.
    const pub = PUBLISHED_AFTER_OPTIONS.some((o) => o.key === filters.publishedKey) ? filters.publishedKey : '';

    setQuery(q);
    setOrder(ord);
    setDuration(dur);
    setPublishedKey(pub);
    setInterpreted(null);

    await runSearch(q, { q, order: ord, duration: dur, publishedKey: pub });
  }

  const TAB_TOOLTIPS = {
    search: 'This search\'s results.',
    favourites: 'Videos you\'ve saved for quick access.',
    history: 'Your past searches — click Re-run to search again.',
    lists: 'Named lists of results you\'ve saved to come back to later.',
    following: 'New videos from the channels and searches you follow.',
  };

  const tabBtn = (key, label, badge, onClick) => (
    <Tooltip key={key} text={TAB_TOOLTIPS[key]}>
    <button
      onClick={onClick || (() => setTab(key))}
      style={{
        padding: '0.35rem 0.85rem', fontSize: '0.8rem', fontWeight: 500,
        fontFamily: 'inherit', borderRadius: '0.5rem', cursor: 'pointer', border: 'none',
        background: tab === key ? 'var(--color-primary)' : 'transparent',
        color:      tab === key ? '#fff' : 'var(--color-muted)',
      }}
    >
      {label}
      {badge > 0 && (
        <span style={{ marginLeft: 5, fontSize: '0.65rem', fontWeight: 700, background: tab === key ? 'rgba(255,255,255,0.3)' : 'var(--color-border)', padding: '0px 5px', borderRadius: 10, color: tab === key ? '#fff' : 'var(--color-muted)' }}>
          {badge}
        </span>
      )}
    </button>
    </Tooltip>
  );

  if (!canUse) return <Navigate to="/" replace />;

  const isBusy = loading || parsing;

  return (
    <TranscriptsContext.Provider value={aiSaved}>
    <div className="p-5 max-w-7xl mx-auto" style={{ fontFamily: 'inherit' }}>

      {/* Header */}
      <div className="mb-5">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: 4 }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#ef4444">
            <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
          </svg>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--color-text)' }}>YouTube</h1>
          <Tooltip text="How YouTube works here, and what it cannot do.">
            <button type="button" onClick={info.open} aria-label="How YouTube works" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', padding: 4, fontSize: '1rem', lineHeight: 1 }}>&#9432;</button>
          </Tooltip>
          <Tooltip text="Take the guided tour of YouTube.">
            <button type="button" onClick={startTour} aria-label="Take the guided tour of YouTube" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', padding: 4, fontSize: '0.9rem', lineHeight: 1 }}>&#129517;</button>
          </Tooltip>
        </div>
        <p className="text-sm" style={{ color: 'var(--color-muted)' }}>
          Search YouTube videos, save favourites, and replay past searches.
        </p>
      </div>

      {/* Search form */}
      <form onSubmit={handleSearch} style={{ marginBottom: '1rem' }} data-guide="search-box">
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 240px', minWidth: 200, position: 'relative' }} data-tour="yt-search">
            <Tooltip text="Type a topic, or describe what you want in plain language — filters like duration or date get picked up automatically.">
              <input
                type="text"
                value={isListening ? (interimText || query) : query}
                onChange={(e) => { setQuery(e.target.value); setInterpreted(null); }}
                placeholder={isListening ? 'Listening…' : 'Search or describe what you want…'}
                style={{
                  width: '100%', padding: '0.5rem 2.5rem 0.5rem 0.75rem',
                  borderRadius: '0.5rem', border: `2px solid ${isListening ? '#ef4444' : 'var(--color-border)'}`,
                  background: 'var(--color-bg)', color: 'var(--color-text)',
                  fontSize: '0.875rem', fontFamily: 'inherit', outline: 'none',
                  boxSizing: 'border-box',
                }}
                onFocus={(e)  => { if (!isListening) e.target.style.borderColor = 'var(--color-primary)'; }}
                onBlur={(e)   => { if (!isListening) e.target.style.borderColor = 'var(--color-border)'; }}
                readOnly={isListening}
              />
            </Tooltip>
            {/* Mic button inside input */}
            {isSTTAvailable && (
              <Tooltip text={isListening ? 'Stop recording.' : 'Search by speaking instead of typing.'}>
                <button
                  type="button"
                  onClick={() => isListening ? stopListening() : startListening()}
                  style={{
                    position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)',
                    background: 'none', border: 'none', cursor: 'pointer', padding: 4,
                    color: isListening ? '#ef4444' : 'var(--color-muted)',
                    animation: isListening ? 'pulse 1s infinite' : 'none',
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill={isListening ? '#ef4444' : 'currentColor'}>
                    <path d="M12 1a4 4 0 0 1 4 4v6a4 4 0 0 1-8 0V5a4 4 0 0 1 4-4zm0 2a2 2 0 0 0-2 2v6a2 2 0 0 0 4 0V5a2 2 0 0 0-2-2zm-7 9a7 7 0 0 0 14 0h2a9 9 0 0 1-8 8.94V23h-2v-2.06A9 9 0 0 1 3 12h2z"/>
                  </svg>
                </button>
              </Tooltip>
            )}
          </div>

          <Tooltip text="How to sort the results — relevance, newest first, most viewed, or highest rated.">
            <select value={order}        onChange={(e) => setOrder(e.target.value)}        style={selectStyle} data-tour="yt-filters" aria-label="Sort results by">
              {ORDER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Tooltip>

          <Tooltip text="Only show videos of roughly this length.">
            <select value={duration}     onChange={(e) => setDuration(e.target.value)}     style={selectStyle}>
              {DURATION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Tooltip>

          <Tooltip text="Only show videos published within this time window.">
            <select value={publishedKey} onChange={(e) => setPublishedKey(e.target.value)} style={selectStyle}>
              {PUBLISHED_AFTER_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          </Tooltip>

          <Tooltip text="Only show streams that are currently broadcasting live, matching your query.">
            <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: '0.8rem', color: 'var(--color-muted)', cursor: 'pointer', padding: '0.4rem 0.2rem' }}>
              <input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
              Live now
            </label>
          </Tooltip>

          <Tooltip text="Run the search with the query and filters above.">
            <button
              type="submit"
              disabled={isBusy || !query.trim()}
              style={{
                ...btnBase,
                padding: '0.5rem 1.25rem',
                background: isBusy || !query.trim() ? 'var(--color-border)' : '#ef4444',
                color: '#fff',
                cursor: isBusy || !query.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              {parsing ? 'Thinking…' : loading ? 'Searching…' : 'Search'}
            </button>
          </Tooltip>
        </div>
      </form>

      {/* Playlist entry */}
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap' }} data-tour="yt-playlist">
        <Tooltip text="Paste a full YouTube playlist URL, or just its playlist id, to open it as an ordered set of videos.">
          <input
            type="text"
            value={playlistInput}
            onChange={(e) => setPlaylistInput(e.target.value)}
            placeholder="Paste a YouTube playlist URL or id…"
            style={{ flex: '1 1 260px', minWidth: 200, padding: '0.4rem 0.6rem', borderRadius: '0.5rem', border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)', fontSize: '0.8rem', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' }}
          />
        </Tooltip>
        <Tooltip text="Open this playlist's videos.">
          <button
            type="button"
            onClick={() => openPlaylist()}
            disabled={!playlistInput.trim()}
            style={{ ...btnBase, padding: '0.4rem 0.9rem', fontSize: '0.8rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)', opacity: !playlistInput.trim() ? 0.6 : 1 }}
          >
            Open playlist
          </button>
        </Tooltip>
      </div>

      {/* Interpreted strip */}
      {interpreted && !isBusy && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: '0.5rem',
          marginBottom: '1rem', padding: '0.5rem 0.75rem',
          borderRadius: '0.5rem', background: 'var(--color-surface)',
          border: '1px solid var(--color-border)', fontSize: '0.75rem',
        }}>
          <span style={{ color: 'var(--color-primary)', fontWeight: 700, flexShrink: 0 }}>✦ AI</span>
          <span style={{ color: 'var(--color-muted)' }}>
            Searched for <strong style={{ color: 'var(--color-text)' }}>"{interpreted.q}"</strong>
            {interpreted.order !== 'relevance' && <> · sorted by <strong style={{ color: 'var(--color-text)' }}>{ORDER_LABEL[interpreted.order]}</strong></>}
            {interpreted.duration !== 'any' && <> · <strong style={{ color: 'var(--color-text)' }}>{DURATION_LABEL[interpreted.duration]}</strong></>}
            {interpreted.publishedKey && <> · <strong style={{ color: 'var(--color-text)' }}>{PUBLISHED_LABEL[interpreted.publishedKey]}</strong></>}
            {interpreted.reasoning && <> — <em>{interpreted.reasoning}</em></>}
          </span>
          <Tooltip text="Dismiss this — it doesn't change your search.">
            <button onClick={() => setInterpreted(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-muted)', marginLeft: 'auto', flexShrink: 0 }}>✕</button>
          </Tooltip>
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '0.25rem', marginBottom: '1rem' }} data-tour="yt-tabs" data-guide="browse-tabs">
        {tabBtn('search',     'Results',    videos.length)}
        {tabBtn('favourites', 'Favourites', favs.length)}
        {tabBtn('history',    'History',    history.length)}
        {tabBtn('lists',      'Lists',      lists.length)}
        {tabBtn('following',  'Following',  followNew.length)}
      </div>

      {/* Error */}
      {quota && (
        <p style={{ margin: '0 0 0.5rem', fontSize: '0.75rem', color: quota.searchesLeft === 0 ? '#b91c1c' : 'var(--color-muted)' }}>
          {quota.searchesLeft === 0
            ? "Today's YouTube search allowance is used up. Searches you have already run still work. It resets at midnight Pacific time."
            : `About ${quota.searchesLeft} new searches left today of YouTube's daily allowance (${quota.used.toLocaleString()} of ${quota.limit.toLocaleString()} units used). Repeat searches are free.`}
        </p>
      )}
      {error && (
        <div style={{ background: '#fee2e2', border: '1px solid #fca5a5', borderRadius: '0.75rem', padding: '0.75rem 1rem', marginBottom: '1rem' }}>
          <p style={{ fontSize: '0.875rem', color: '#b91c1c', margin: 0 }}>{error}</p>
        </div>
      )}

      {/* ── Search Results ─────────────────────────────────────────────────── */}
      {tab === 'search' && (() => {
        const inChannel  = !!channelView;
        const inPlaylist = !!playlistView && !inChannel;
        const extraView  = inChannel || inPlaylist;
        const extraLoading = inChannel ? channelLoading : (inPlaylist ? playlistLoading : false);
        const extraVideos  = inChannel ? channelVideos  : (inPlaylist ? playlistVideos  : []);
        const extraBack    = inChannel ? backToSearch   : backFromPlaylist;
        const extraLabel   = inChannel ? <>Videos from <strong style={{ color: 'var(--color-text)' }}>{channelView.channelName}</strong></> : 'Playlist videos';

        return (
        <div>
          {extraView && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <Tooltip text="Go back to your search results.">
                <button onClick={extraBack} style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                  ← Back to search
                </button>
              </Tooltip>
              <p style={{ fontSize: '0.8rem', color: 'var(--color-muted)', margin: 0 }}>{extraLabel}</p>
            </div>
          )}

          {(extraView ? extraLoading : isBusy) && (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', color: 'var(--color-muted)', fontSize: '0.9rem' }}>
              {inChannel ? 'Loading channel videos…' : inPlaylist ? 'Loading playlist videos…' : (parsing ? 'Understanding your request…' : 'Searching YouTube…')}
            </div>
          )}
          {!extraView && !isBusy && videos.length === 0 && (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem' }}>
              <svg width="48" height="48" viewBox="0 0 24 24" fill="#d1d5db" style={{ margin: '0 auto 1rem' }}>
                <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"/>
              </svg>
              <p style={{ color: 'var(--color-muted)', fontSize: '0.9rem' }}>
                Enter a topic above or describe what you want to find.
              </p>
            </div>
          )}
          {extraView && !extraLoading && extraVideos.length === 0 && (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem' }}>
              <p style={{ color: 'var(--color-muted)', fontSize: '0.9rem' }}>{inChannel ? 'No videos found for this channel.' : 'No videos found in this playlist.'}</p>
            </div>
          )}
          {((extraView && !extraLoading && extraVideos.length > 0) || (!extraView && !isBusy && videos.length > 0)) && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <p style={{ fontSize: '0.75rem', color: 'var(--color-muted)', margin: 0 }}>
                  {extraView
                    ? `Showing ${extraVideos.length} videos`
                    : `Showing ${videos.length} of ~${totalResults.toLocaleString()} results`}
                </p>
                <SelectBar sel={resultsSel} allIds={(extraView ? extraVideos : videos).map((v) => v.id)} verb="Remove" noun="videos"
                  tip="Take the ticked videos off this page. Nothing saved is changed; search again to bring them back." onDelete={async (ids) => hideFromResults(ids)} />
                <Tooltip text="Save this whole set of results as a named list you can come back to later.">
                  <button onClick={() => setSaveListOpen(true)} style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                    Save this search as a list
                  </button>
                </Tooltip>
                {(channelView || (!extraView && query.trim())) && (
                  <Tooltip text={channelView ? 'Follow this channel: its new videos will show on the Following tab and in Needs attention.' : 'Follow this search: videos that match it and are new will show on the Following tab and in Needs attention. Checked once a day.'}>
                    <button
                      onClick={channelView ? () => toggleFollowChannel({ channelId: channelView.channelId, channel: channelView.channelName }) : followCurrentSearch}
                      style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}
                    >
                      {channelView
                        ? (follows.some((f) => f.kind === 'channel' && f.channelId === channelView.channelId) ? '✓ Following this channel' : '+ Follow this channel')
                        : '+ Follow this search'}
                    </button>
                  </Tooltip>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
                {(extraView ? extraVideos : videos).map((v) => (
                  <VideoCard key={v.id} video={v} isFav={favSet.has(v.id)} onPlay={setActiveVideo} onToggleFav={toggleFav} select={selProps(resultsSel, v.id)} />
                ))}
              </div>
              {!extraView && nextPage && (
                <div style={{ textAlign: 'center', marginTop: '1.25rem' }}>
                  <Tooltip text="Show the next 20 results for this same search, with the same filters. Each extra page uses one search from today's YouTube allowance.">
                    <button onClick={loadMore} disabled={loadingMore} style={{ ...btnBase, padding: '0.5rem 1.25rem', fontSize: '0.8rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-text)', opacity: loadingMore ? 0.6 : 1 }}>
                      {loadingMore ? 'Loading…' : 'Load more'}
                    </button>
                  </Tooltip>
                </div>
              )}
            </>
          )}
        </div>
        );
      })()}

      {/* ── Favourites ─────────────────────────────────────────────────────── */}

      {/* ── Following ─────────────────────────────────────────── */}
      {tab === 'following' && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>
              New from what you follow{followNew.length > 0 ? ` (${followNew.length})` : ''}
            </p>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Tooltip text="Look for new uploads from the channels you follow right now. Followed searches are checked once a day.">
                <button onClick={checkFollowsNow} disabled={followChecking || follows.filter((f) => f.kind === 'channel').length === 0} style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)', opacity: followChecking ? 0.6 : 1 }}>
                  {followChecking ? 'Checking…' : 'Check now'}
                </button>
              </Tooltip>
              <SelectBar sel={followNewSel} allIds={followNew.map((v) => v.id)} verb="Dismiss" noun="videos"
                tip="Mark the ticked new videos as seen so they leave this list. Nothing is deleted from YouTube." onDelete={dismissNew} />
              <Tooltip text="Clear the list of new videos. They are not deleted from YouTube, you just will not be reminded of them.">
                <button onClick={markAllFollowSeen} disabled={followNew.length === 0} style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)', opacity: followNew.length === 0 ? 0.5 : 1 }}>
                  Mark all as seen
                </button>
              </Tooltip>
            </div>
          </div>

          {followNew.length > 0 ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
              {followNew.map((v) => (
                <VideoCard key={v.id} video={v} isFav={favSet.has(v.id)} onPlay={setActiveVideo} onToggleFav={toggleFav} select={selProps(followNewSel, v.id)} />
              ))}
            </div>
          ) : (
            <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', margin: '0 0 1.5rem' }}>
              {follows.length === 0
                ? 'You are not following anything yet. Open a video and press "+ Follow channel", or run a search and press "Follow this search". New videos from them will appear here and in Needs attention.'
                : 'Nothing new right now. Channels are checked about every 5 hours and searches about once a day.'}
            </p>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', margin: '0 0 0.5rem' }}>
            <p style={{ margin: 0, fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>You follow</p>
            <SelectBar sel={followSel} allIds={follows.map((f) => f.id)} verb="Unfollow" noun="follows"
              tip="Stop following the ticked channels and searches. They go to the recycle bin for 30 days, so you can bring them back." onDelete={unfollowMany} />
          </div>
          {follows.length === 0 && <p style={{ color: 'var(--color-muted)', fontSize: '0.8rem', margin: 0 }}>Nothing yet.</p>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {follows.map((f) => (
              <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.5rem 0.75rem', borderRadius: '0.5rem', border: `1px solid ${followSel.mode && followSel.has(f.id) ? 'var(--color-primary)' : 'var(--color-border)'}`, background: 'var(--color-surface)' }}>
                {followSel.mode && (
                  <input type="checkbox" checked={followSel.has(f.id)} onChange={() => followSel.toggle(f.id)} aria-label={`Select ${f.kind === 'channel' ? f.channelTitle : f.query}`} style={{ cursor: 'pointer', flexShrink: 0 }} />
                )}
                <span aria-hidden="true" style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', width: 56, flexShrink: 0 }}>{f.kind === 'channel' ? 'Channel' : 'Search'}</span>
                <span style={{ flex: 1, minWidth: 0, fontSize: '0.85rem', color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {f.kind === 'channel' ? f.channelTitle : `“${f.query}”`}
                  {f.lastError && <span style={{ color: '#b91c1c', fontSize: '0.72rem', marginLeft: 8 }}>could not check: {f.lastError}</span>}
                </span>
                {f.newCount > 0 && <span style={{ fontSize: '0.7rem', fontWeight: 700, background: 'var(--color-primary)', color: '#fff', padding: '1px 7px', borderRadius: 10 }}>{f.newCount} new</span>}
                <span style={{ fontSize: '0.72rem', color: 'var(--color-muted)', flexShrink: 0 }}>{f.lastCheckedAt ? `checked ${timeAgo(f.lastCheckedAt)}` : 'not checked yet'}</span>
              </div>
            ))}
          </div>
          <p style={{ color: 'var(--color-muted)', fontSize: '0.72rem', margin: '0.75rem 0 0' }}>
            Up to {followLimits.channel} channels and {followLimits.search} searches. A search uses a lot of YouTube&apos;s daily allowance, so it is checked once a day; a channel costs almost nothing.
          </p>
        </div>
      )}

      {tab === 'favourites' && (
        <div>
          {favs.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem' }}>
              <p style={{ color: 'var(--color-muted)', fontSize: '0.9rem' }}>No saved videos yet. Click the heart icon on any video to save it.</p>
            </div>
          ) : (() => {
            const shown = searchFavourites(favs, { search: favSearch, category: favCategory, tags: favTags }, captionHits);
            const withTranscript = favs.filter((f) => f.hasTranscript).length;
            const groups = groupFavourites(shown, favGroup);
            const filtering = !!(favSearch.trim() || favCategory || favTags.length);
            const miniBtn = { fontFamily: 'inherit', cursor: 'pointer', fontSize: '0.72rem', padding: '0.2rem 0.6rem', borderRadius: 999 };
            return (
              <>
                <div data-tour="fav-filters" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <Tooltip text="Search your favourites by title, channel, category, tag, or what is said in a saved transcript. Every word you type has to match.">
                    <input
                      value={favSearch}
                      onChange={(e) => setFavSearch(e.target.value)}
                      placeholder="Search titles, tags and transcripts…"
                      aria-label="Search favourites"
                      style={{ ...selectStyle, cursor: 'text', flex: '1 1 14rem', minWidth: 0 }}
                    />
                  </Tooltip>
                  <Tooltip text="Show only the videos in one category.">
                    <select value={favCategory} onChange={(e) => setFavCategory(e.target.value)} aria-label="Filter by category" style={selectStyle}>
                      <option value="">All categories</option>
                      {labelInfo.categories.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
                      {favs.some((f) => !f.category) && <option value={UNCATEGORISED}>{UNCATEGORISED}</option>}
                    </select>
                  </Tooltip>
                  <Tooltip text="Lay the favourites out in groups.">
                    <select value={favGroup} onChange={(e) => setFavGroup(e.target.value)} aria-label="Group favourites" style={selectStyle}>
                      <option value="category">Group by category</option>
                      <option value="none">No grouping</option>
                      <option value="channel">Group by channel</option>
                    </select>
                  </Tooltip>
                  <SelectBar sel={favSel} allIds={shown.map((f) => f.videoId || f.video_id)} verb="Remove" noun="videos"
                    tip="Remove the ticked videos from your favourites. Their kept transcripts go too; notes already made stay in Notes." onDelete={deleteFavs} />
                  {filtering && (
                    <button onClick={() => { setFavSearch(''); setFavCategory(''); setFavTags([]); }} style={{ ...miniBtn, border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-muted)' }}>
                      Clear filters
                    </button>
                  )}
                </div>
                <p style={{ margin: '0 0 0.6rem', fontSize: '0.72rem', color: 'var(--color-muted)' }}>
                  Press Category &amp; tags on a video to file it. Click a category or tag on a video, or a tag below, to filter. Search also reads the saved transcripts ({withTranscript} of {favs.length} videos have one saved).
                </p>
                {labelInfo.tags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: '0.75rem' }}>
                    {labelInfo.tags.map((t) => {
                      const on = favTags.includes(t.name);
                      return (
                        <button key={t.name} aria-pressed={on} onClick={() => setFavTags((cur) => (on ? cur.filter((x) => x !== t.name) : [...cur, t.name]))}
                          style={{ ...miniBtn, border: '1px solid var(--color-border)', background: on ? 'var(--color-primary)' : 'var(--color-bg)', color: on ? '#fff' : 'var(--color-muted)' }}>
                          #{t.name} {t.count}
                        </button>
                      );
                    })}
                  </div>
                )}
                {filtering && <p style={{ margin: '0 0 0.5rem', fontSize: '0.75rem', color: 'var(--color-muted)' }}>{shown.length} of {favs.length} videos</p>}
                {shown.length === 0 ? (
                  <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', padding: '1.5rem 0' }}>No favourites match. Try fewer words or clear the filters.</p>
                ) : groups.map((g) => (
                  <div key={g.key} style={{ marginBottom: '1rem' }}>
                    {g.label && <h3 style={{ margin: '0 0 0.4rem', fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-text)' }}>{g.label} <span style={{ fontWeight: 400, color: 'var(--color-muted)' }}>({g.items.length})</span></h3>}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      {g.items.map((fav) => (
                        <FavCard
                          key={fav.videoId || fav.video_id}
                          fav={fav}
                          hit={favSearch.trim().length >= 3 ? captionHits[fav.videoId || fav.video_id] : null}
                          noteId={videoNotes[fav.videoId || fav.video_id]}
                          select={selProps(favSel, fav.videoId || fav.video_id)}
                          onPlay={setActiveVideo}
                          onLabels={(id) => { setJustSaved(false); setLabelsFor(id); }}
                          onNote={createNoteFromFav}
                          onPickCategory={(c) => setFavCategory(c)}
                          onPickTag={(t) => setFavTags((cur) => (cur.includes(t) ? cur : [...cur, t]))}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </>
            );
          })()}
        </div>
      )}

      {/* ── History ────────────────────────────────────────────────────────── */}
      {tab === 'history' && (
        <div>
          <div style={{ marginBottom: '1rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem', overflow: 'hidden' }}>
            <Tooltip text="Videos you've opened recently, most recent first.">
              <button
                onClick={() => setShowWatchHistory((s) => !s)}
                style={{ ...btnBase, width: '100%', textAlign: 'left', padding: '0.75rem 1rem', background: 'none', color: 'var(--color-text)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
              >
                <span>Recently watched {watchHistory.length > 0 && `(${watchHistory.length})`}</span>
                <span style={{ color: 'var(--color-muted)', fontSize: '0.75rem' }}>{showWatchHistory ? '▲ Hide' : '▼ Show'}</span>
              </button>
            </Tooltip>
            {showWatchHistory && (
              <div style={{ borderTop: '1px solid var(--color-border)', padding: '0.75rem 1rem' }}>
                {watchHistory.length === 0 ? (
                  <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem', margin: 0 }}>Nothing watched yet — opening a video records it here.</p>
                ) : (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: '0.5rem' }}>
                      <SelectBar sel={watchSel} allIds={watchHistory.map((v) => v.videoId)} verb="Delete" noun="videos"
                        tip="Delete the ticked videos from your watch history. They go to the recycle bin for 30 days." onDelete={deleteWatched} />
                      <Tooltip text="Remove every entry from your watch history. They go to the recycle bin for 30 days.">
                        <button
                          onClick={async () => {
                            const res = await api.delete('/api/youtube/watch-history/all').catch(() => null);
                            const data = res ? await res.json().catch(() => ({})) : {};
                            setWatchHistory([]);
                            offerUndo({ message: 'Recently watched cleared.', binIds: data.binIds, after: loadWatchHistory });
                          }}
                          style={{ fontSize: '0.7rem', padding: '2px 8px', borderRadius: 5, border: '1px solid var(--color-border)', background: 'none', color: 'var(--color-muted)', cursor: 'pointer', fontFamily: 'inherit' }}
                        >
                          Clear all
                        </button>
                      </Tooltip>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
                      {watchHistory.map((v) => (
                        <VideoCard
                          key={v.videoId}
                          video={{ id: v.videoId, title: v.title, channel: v.channel, thumbnail: v.thumbnail, duration: v.duration, viewCount: v.viewCount, publishedAt: v.publishedAt }}
                          isFav={favSet.has(v.videoId)}
                          onPlay={setActiveVideo}
                          onToggleFav={toggleFav}
                          select={selProps(watchSel, v.videoId)}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        {history.length > 0 && (
          <div style={{ marginBottom: '0.6rem' }}>
            <SelectBar sel={historySel} allIds={history.map((r) => r.id)} verb="Delete" noun="searches"
              tip="Delete the ticked searches from your search history. They go to the recycle bin for 30 days." onDelete={deleteSearches} />
          </div>
        )}
        <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem', overflow: 'hidden' }}>
          {history.length === 0 ? (
            <p style={{ padding: '2rem', textAlign: 'center', color: 'var(--color-muted)', fontSize: '0.875rem' }}>No search history yet.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
              <thead>
                <tr style={{ background: 'var(--color-bg)' }}>
                  {[...(historySel.mode ? ['Pick'] : []), 'Query', 'Filters', 'Results', 'When', ''].map((h) => (
                    <th key={h} style={{ padding: '0.6rem 0.9rem', textAlign: 'left', fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-muted)', borderBottom: '1px solid var(--color-border)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.map((row) => {
                  const f = row.filters || {};
                  const filterParts = [
                    f.order && f.order !== 'relevance' ? f.order : null,
                    f.duration && f.duration !== 'any' ? f.duration : null,
                    f.publishedAfter ? 'date filtered' : null,
                  ].filter(Boolean);
                  return (
                    <tr key={row.id} style={{ borderTop: '1px solid var(--color-border)', background: historySel.has(row.id) ? 'var(--color-bg)' : undefined }}>
                      {historySel.mode && (
                        <td style={{ padding: '0.6rem 0.9rem' }}>
                          <input type="checkbox" checked={historySel.has(row.id)} onChange={() => historySel.toggle(row.id)} aria-label={`Select search ${row.query}`} style={{ width: 18, height: 18, cursor: 'pointer' }} />
                        </td>
                      )}
                      <td style={{ padding: '0.6rem 0.9rem', color: 'var(--color-text)', fontWeight: 600 }}>{row.query}</td>
                      <td style={{ padding: '0.6rem 0.9rem', color: 'var(--color-muted)' }}>{filterParts.length ? filterParts.join(', ') : '—'}</td>
                      <td style={{ padding: '0.6rem 0.9rem', color: 'var(--color-muted)' }}>{row.resultCount ?? row.result_count}</td>
                      <td style={{ padding: '0.6rem 0.9rem', color: 'var(--color-muted)', whiteSpace: 'nowrap' }}>{timeAgo(row.createdAt || row.created_at)}</td>
                      <td style={{ padding: '0.6rem 0.9rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <Tooltip text="Run this search again with the same query and filters.">
                          <button onClick={() => replaySearch(row)} style={{ fontSize: '0.7rem', fontWeight: 600, padding: '2px 8px', borderRadius: 5, border: '1px solid var(--color-primary)', background: 'none', color: 'var(--color-primary)', cursor: 'pointer', marginRight: 6, fontFamily: 'inherit' }}>Re-run</button>
                        </Tooltip>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        </div>
      )}

      {/* ── Lists ──────────────────────────────────────────────────────────── */}
      {tab === 'lists' && (
        <div>
          {openList ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                <Tooltip text="Go back to your saved lists.">
                  <button onClick={() => setOpenList(null)} style={{ ...btnBase, padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: 'var(--color-bg)', border: '1px solid var(--color-border)', color: 'var(--color-muted)' }}>
                    ← Back to lists
                  </button>
                </Tooltip>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--color-text)', margin: 0 }}>{openList.title}</p>
                  {openList.purpose && <p style={{ fontSize: '0.8rem', color: 'var(--color-muted)', margin: '2px 0 0', whiteSpace: 'pre-wrap' }}>{openList.purpose}</p>}
                </div>
                <Tooltip text="Delete this saved list. It goes to the recycle bin for 30 days.">
                  <button onClick={() => deleteSavedList(openList.id)} style={{ ...btnBase, marginLeft: 'auto', padding: '0.3rem 0.7rem', fontSize: '0.75rem', background: '#fee2e2', border: '1px solid #fca5a5', color: '#ef4444' }}>
                    Delete list
                  </button>
                </Tooltip>
              </div>
              {openList.videos.length === 0 ? (
                <p style={{ color: 'var(--color-muted)', fontSize: '0.85rem' }}>This list has no videos.</p>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '1rem' }}>
                  {openList.videos.map((v) => (
                    <VideoCard
                      key={v.videoId}
                      video={{ id: v.videoId, title: v.title, channel: v.channel, thumbnail: v.thumbnail, duration: v.duration, viewCount: v.viewCount, publishedAt: v.publishedAt }}
                      isFav={favSet.has(v.videoId)}
                      onPlay={setActiveVideo}
                      onToggleFav={toggleFav}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : listLoading ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', color: 'var(--color-muted)', fontSize: '0.9rem' }}>Loading list…</div>
          ) : lists.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '4rem 2rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: '1rem' }}>
              <p style={{ color: 'var(--color-muted)', fontSize: '0.9rem' }}>No saved lists yet. Run a search, then use "Save this search as a list".</p>
            </div>
          ) : (
            <div>
            <div style={{ marginBottom: '0.75rem' }}>
              <SelectBar sel={listSel} allIds={lists.map((l) => l.id)} verb="Delete" noun="lists"
                tip="Delete the ticked lists. They go to the recycle bin for 30 days, so you can bring them back." onDelete={deleteSavedLists} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {lists.map((l) => (
                <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.75rem 1rem', borderRadius: '0.5rem', border: `1px solid ${listSel.mode && listSel.has(l.id) ? 'var(--color-primary)' : 'var(--color-border)'}`, background: 'var(--color-surface)' }}>
                  {listSel.mode && (
                    <input type="checkbox" checked={listSel.has(l.id)} onChange={() => listSel.toggle(l.id)} aria-label={`Select ${l.title}`} style={{ cursor: 'pointer', flexShrink: 0 }} />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--color-text)', margin: 0 }}>{l.title}</p>
                    {l.purpose && <p style={{ fontSize: '0.75rem', color: 'var(--color-text)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={l.purpose}>{l.purpose}</p>}
                    <p style={{ fontSize: '0.7rem', color: 'var(--color-muted)', margin: '2px 0 0' }}>{l.itemCount} video{l.itemCount === 1 ? '' : 's'} · {timeAgo(l.createdAt)}</p>
                  </div>
                  <Tooltip text="Open this list's videos.">
                    <button onClick={() => openSavedList(l)} style={{ fontSize: '0.75rem', fontWeight: 600, padding: '4px 10px', borderRadius: 5, border: '1px solid var(--color-primary)', background: 'none', color: 'var(--color-primary)', cursor: 'pointer', fontFamily: 'inherit' }}>Open</button>
                  </Tooltip>
                </div>
              ))}
            </div>
            </div>
          )}
        </div>
      )}

      {/* Video Modal */}
      {activeVideo && (
        <VideoModal
          video={activeVideo}
          isFav={favSet.has(activeVideo.id)}
          onClose={() => setActiveVideo(null)}
          onToggleFav={toggleFav}
          onMoreFromChannel={openMoreFromChannel}
          isFollowing={follows.some((f) => f.kind === 'channel' && f.channelId === activeVideo.channelId)}
          onToggleFollow={toggleFollowChannel}
          noteId={videoNotes[activeVideo.id]}
          onLabels={(id) => { setJustSaved(false); setLabelsFor(id); }}
          onNote={createNoteFromFav}
        />
      )}

      {labelsFor && favById(labelsFor) && (
        <FavLabelsDialog
          fav={favById(labelsFor)}
          categories={labelInfo.categories}
          tags={labelInfo.tags}
          onSave={saveLabels}
          justSaved={justSaved}
          onClose={() => { setLabelsFor(null); setJustSaved(false); }}
        />
      )}

      {saveListOpen && (
        <SaveListDialog
          count={listSource().length}
          defaultTitle={channelView ? `${channelView.channelName} videos` : (playlistView ? 'Playlist videos' : query)}
          onSave={saveCurrentSearchAsList}
          onClose={() => setSaveListOpen(false)}
        />
      )}

      <YoutubeTutorChat currentTool="search-box" onOpenTool={openToolById} />

      {info.show && (
        <ToolInfoModal title="How YouTube Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>
            Find videos, watch them here, and pull the useful parts out of them. Not sure what to do? Press the round button at the bottom right and tell the guide in your own words.
          </p>
          <div className="rounded-lg p-3 text-sm space-y-2" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}>
            {HOW_IT_WORKS.map(([heading, text]) => (
              <p key={heading} style={{ color: 'var(--color-text)' }}><strong>{heading}</strong> — {text}</p>
            ))}
          </div>
        </ToolInfoModal>
      )}

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
      `}</style>
    </div>
    </TranscriptsContext.Provider>
  );
}
