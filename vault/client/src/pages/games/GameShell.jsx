import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Dialog from '../../components/Dialog';
import Tooltip from '../../components/Tooltip';
import { useIcon } from '../../providers/IconProvider';
import { getStats } from './gameStore';

/**
 * The frame every game sits in: back to All games, How to play, Stats and New game across the top, then the game.
 * `bestLabel` names the stats "best" figure ("Fewest guesses", "Best score"); `toolbar` holds mode pickers; `side` is shown beside the
 * board from xl (found-word lists and the like) and under it on smaller screens.
 */
export function GameShell({ gameId, title, howTo, onNew, newTip = 'Start a new game.', bestLabel = 'Best score', toolbar, side, children }) {
  const getIcon = useIcon();
  const navigate = useNavigate();
  const [panel, setPanel] = useState(null);
  const [stats, setStats] = useState(() => getStats(gameId));
  const openStats = () => { setStats(getStats(gameId)); setPanel('stats'); };

  return (
    <div className="gm-game">
      <header className="gm-head">
        <Tooltip text="Back to all games.">
          <button type="button" className="gm-icon-btn" onClick={() => navigate('/games')} aria-label="Back to all games">{getIcon('arrow-left', { size: 18 })}</button>
        </Tooltip>
        <h2 className="gm-title">{title}</h2>
        <Tooltip text="How to play this game, and its keyboard keys.">
          <button type="button" className="gm-icon-btn" onClick={() => setPanel('how')} aria-label="How to play">{getIcon('help-circle', { size: 18 })}</button>
        </Tooltip>
        <Tooltip text="Your stats for this game: played, wins, streaks and your best.">
          <button type="button" className="gm-icon-btn" onClick={openStats} aria-label="Stats">{getIcon('bar-chart', { size: 18 })}</button>
        </Tooltip>
        <Tooltip text={newTip}>
          <button type="button" className="gm-btn primary" onClick={onNew}>New game</button>
        </Tooltip>
      </header>
      {toolbar && <div className="gm-toolbar">{toolbar}</div>}
      <div className={`gm-body${side ? ' has-side' : ''}`}>
        <main className="gm-main">{children}</main>
        {side && <aside className="gm-side">{side}</aside>}
      </div>
      {panel === 'how' && (
        <Dialog title={`How to play ${title.replace(/ #\d+$/, '')}`} onClose={() => setPanel(null)} size="md">
          <div className="gm-howto text-sm leading-relaxed" style={{ color: 'var(--color-text)' }}>{howTo}</div>
        </Dialog>
      )}
      {panel === 'stats' && (
        <Dialog title={`${title.replace(/ #\d+$/, '')} stats`} onClose={() => setPanel(null)} size="md">
          <div className="gm-stats">
            <Stat n={stats.played} label="Played" />
            <Stat n={stats.played ? `${Math.round((stats.wins / stats.played) * 100)}%` : '–'} label="Won" />
            <Stat n={stats.streak} label="Streak" />
            <Stat n={stats.maxStreak} label="Best streak" />
            <Stat n={stats.best ?? '–'} label={bestLabel} />
          </div>
          <p className="text-xs mt-4" style={{ color: 'var(--color-muted)' }}>Saved to your account, so the same stats show on your phone and PC.</p>
        </Dialog>
      )}
    </div>
  );
}

const Stat = ({ n, label }) => (
  <div className="gm-stat"><strong>{n}</strong><span>{label}</span></div>
);

/** A row of mutually exclusive choices (mode, difficulty, size), 44px tall for fingers. options: [{ value, label, tip }]. */
export function Segmented({ value, options, onChange, label }) {
  return (
    <div className="gm-segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <Tooltip key={String(o.value)} text={o.tip}>
          <button type="button" role="radio" aria-checked={o.value === value}
            className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
