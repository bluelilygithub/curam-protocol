import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import { useIcon } from '../providers/IconProvider';
import { DEFAULT_FEATURE_ACCESS } from '../utils/featureAccess';
import Tooltip from '../components/Tooltip';
import Skeleton from '../components/Skeleton';
import EmptyState from '../components/EmptyState';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import { startGamesTour, TOUR_KEY as GAMES_TOUR_KEY } from '../utils/tours/gamesTour';
import GamesTutorChat from './games/GamesTutorChat';
import { GAMES, GUIDE_TOOLS, HOW_IT_WORKS, TOOL_BLURBS, TOOL_TIPS } from './games/gamesTools.mjs';
import { getStats, hasPendingSaves, loadAll, sendAll } from './games/gameStore';
import './games/games.css';

// Each game loads only when it is opened.
const GAME_COMPONENTS = {
  'five-letters': lazy(() => import('./games/fiveLetters/FiveLetters')),
  'letter-grid': lazy(() => import('./games/letterGrid/LetterGrid')),
  groups: lazy(() => import('./games/groups/Groups')),
  'word-hive': lazy(() => import('./games/wordHive/WordHive')),
  'four-in-a-row': lazy(() => import('./games/fourInARow/FourInARow')),
  2048: lazy(() => import('./games/g2048/Game2048')),
  'dots-and-boxes': lazy(() => import('./games/dotsAndBoxes/DotsAndBoxes')),
};

/**
 * Games: seven puzzle games. /games is the front page of cards, /games/:gameId is one game. Progress and stats are saved to the account
 * (games/gameStore.js, /api/games) so they follow the person between phone and PC. Docs: docs/games.md.
 */
export default function GamesPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.isAdmin;
  const getIcon = useIcon();
  const navigate = useNavigate();
  const { gameId } = useParams();
  const [params, setParams] = useSearchParams();
  const info = useToolInfoModal('vault_games_info_seen');
  const game = GAMES.find((g) => g.id === gameId);

  const [featureAccess, setFeatureAccess] = useState({ ...DEFAULT_FEATURE_ACCESS });
  const [accessKnown, setAccessKnown] = useState(false);
  const canUse = isAdmin || featureAccess.games !== false;
  useEffect(() => {
    api.get('/api/settings/feature-access')
      .then((r) => r.json())
      .then((d) => { if (d?.flags) setFeatureAccess({ ...DEFAULT_FEATURE_ACCESS, ...d.flags }); })
      .catch(() => {})
      .finally(() => setAccessKnown(true));
  }, []);

  // Saves: load them all once; until they are in, no game runs (a game started without them would overwrite the saved one).
  const [saves, setSaves] = useState('loading'); // 'loading' | 'ready' | 'failed'
  const [version, setVersion] = useState(0); // bumped when saves are reloaded, so the open game re-reads them
  const reload = useCallback(() => {
    setSaves('loading');
    loadAll().then((ok) => { setSaves(ok ? 'ready' : 'failed'); setVersion((v) => v + 1); });
  }, []);
  useEffect(() => { reload(); }, [reload]);

  // Leaving the page or switching away sends waiting saves now. Coming back picks up anything saved on another device meanwhile.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'hidden') sendAll();
      else if (!hasPendingSaves()) loadAll().then((ok) => ok && setVersion((v) => v + 1));
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { document.removeEventListener('visibilitychange', onVisible); sendAll(); };
  }, []);

  // Settings -> Games Tour opens /games?tour=1.
  useEffect(() => {
    if (params.get('tour') && !gameId) {
      const next = new URLSearchParams(params); next.delete('tour');
      setParams(next, { replace: true });
      setTimeout(() => startGamesTour(), 300);
    }
  }, [params, gameId]); // eslint-disable-line react-hooks/exhaustive-deps

  const startTour = () => {
    try { localStorage.removeItem(GAMES_TOUR_KEY); } catch (_) { /* ignore */ }
    if (gameId) { navigate('/games?tour=1'); return; }
    startGamesTour();
  };

  // The guide's "Open" buttons open a game, or the front page.
  const openToolById = (toolId) => {
    const target = GUIDE_TOOLS.find((t) => t.id === toolId);
    if (target) navigate(target.tool === 'home' ? '/games' : `/games/${target.tool}`);
  };

  if (accessKnown && !canUse) return <Navigate to="/" replace />;
  if (gameId && !game) return <Navigate to="/games" replace />;

  const iconBtn = { color: 'var(--color-muted)', lineHeight: 1, background: 'none', border: 'none', padding: 0, cursor: 'pointer' };
  const Game = game && GAME_COMPONENTS[game.id];
  const loadingBlock = <div className="w-full max-w-md mx-auto pt-8 px-6"><Skeleton lines={5} label="Loading your games" /></div>;

  return (
    <>
      <div className="games-root min-h-[calc(100dvh-3rem)]" style={{ background: 'var(--color-bg)' }}>
        {!game && (
          <div className="flex flex-wrap items-center gap-2 px-6 pt-4 pb-2 max-w-[1700px] mx-auto">
            <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ background: 'var(--color-surface)', color: 'var(--color-primary)' }}>
              {getIcon('gamepad', { size: 16 })}
            </div>
            <h1 className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>Games</h1>
            <Tooltip text="How Games works: saving, stats and keyboard play.">
              <button type="button" onClick={info.open} aria-label="How Games works" className="transition-opacity duration-200 hover:opacity-60" style={iconBtn}>{getIcon('info', { size: 13 })}</button>
            </Tooltip>
            <Tooltip text="Take the guided tour of Games.">
              <button type="button" onClick={startTour} aria-label="Take the Games tour" className="transition-opacity duration-200 hover:opacity-60" style={iconBtn}>{getIcon('compass', { size: 13 })}</button>
            </Tooltip>
            <p className="text-sm ml-2" style={{ color: 'var(--color-muted)' }}>{TOOL_BLURBS.home}</p>
          </div>
        )}

        {saves === 'loading' ? loadingBlock : saves === 'failed' ? (
          <div className="px-6 pt-8 max-w-xl mx-auto">
            <EmptyState icon="gamepad" title="Your games could not be loaded"
              body="Your saved games and stats are kept in your account, and the server could not be reached just now. Games stay closed until they load, so nothing you have saved is overwritten."
              action={<button type="button" onClick={reload} className="px-3.5 py-1.5 rounded-lg text-sm font-medium transition-opacity duration-200 hover:opacity-70" style={{ background: 'var(--color-primary)', color: 'var(--color-on-primary)' }}>Try again</button>} />
          </div>
        ) : Game ? (
          <Suspense fallback={loadingBlock}>
            <Game key={`${game.id}:${version}`} />
          </Suspense>
        ) : (
          <div className="gm-cards" data-tour="games-cards">
            {GAMES.map((g) => <GameCard key={g.id} game={g} />)}
          </div>
        )}
      </div>

      {info.show && (
        <ToolInfoModal title="How Games Works" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>
            Seven puzzle games for your phone and PC. Not sure what to play? Press the round guide button at the bottom right and say what you feel like.
          </p>
          <div className="rounded-lg p-3 text-sm space-y-2" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}>
            {HOW_IT_WORKS.map(([heading, text]) => (
              <p key={heading} style={{ color: 'var(--color-text)' }}><strong>{heading}</strong> — {text}</p>
            ))}
          </div>
        </ToolInfoModal>
      )}

      <GamesTutorChat currentTool={game ? game.id : 'home'} onOpenTool={openToolById} />
    </>
  );
}

function GameCard({ game }) {
  const s = getStats(game.id);
  const tone = `var(--chart-${game.tone}, var(--color-primary))`;
  return (
    <Tooltip text={TOOL_TIPS[game.id]}>
      <Link to={`/games/${game.id}`} className="gm-card">
        <span className="gm-card-mark" aria-hidden
          style={{ color: tone, background: `color-mix(in srgb, ${tone} 16%, var(--color-surface))`, fontSize: game.mark.length > 2 ? '1rem' : game.mark.length > 1 ? '1.4rem' : '1.9rem' }}>
          {game.mark}
        </span>
        <span className="gm-card-text">
          <strong>{game.label}</strong>
          <span>{TOOL_BLURBS[game.id]}</span>
          <small>{s.played ? `Played ${s.played}${s.best != null ? ` · Best ${s.best}` : ''}` : 'Not played yet'}</small>
        </span>
      </Link>
    </Tooltip>
  );
}
