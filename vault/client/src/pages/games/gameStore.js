// Each game's saved progress and stats, kept in the person's Vault account (GET/PUT /api/games, docs/games.md) so a game started on the
// phone carries on on the PC. Everything is loaded once when the Games page opens; a change is sent a moment later (one PUT per game,
// however many moves happen in between) and straight away when the page is left or hidden.
import api from '../../utils/apiClient';
import useToastStore from '../../store/toastStore';

const SEND_AFTER_MS = 800;
let data = {}; // { [gameId]: { state: { [key]: value }, stats: { played, wins, streak, maxStreak, best } } }
const timers = {};
let warned = false;
let inFlight = 0; // saves sent but not answered yet

const entry = (game) => (data[game] ||= { state: {}, stats: {} });

/** Loads every game's save from the account. Resolves to false (and starts empty) if the server could not be reached. */
export async function loadAll() {
  try {
    const res = await api.get('/api/games');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()).games || {};
    return true;
  } catch {
    data = {};
    return false;
  }
}

/** True while a save is waiting or on its way; reloading then could bring back an older copy. */
export const hasPendingSaves = () => Object.keys(timers).length > 0 || inFlight > 0;

export function load(game, key, fallback) {
  const v = entry(game).state[key];
  return v === undefined ? fallback : v;
}

export function save(game, key, value) {
  entry(game).state[key] = value;
  queue(game);
}

function queue(game) {
  clearTimeout(timers[game]);
  timers[game] = setTimeout(() => send(game), SEND_AFTER_MS);
}

async function send(game) {
  clearTimeout(timers[game]);
  delete timers[game];
  inFlight += 1;
  try {
    const res = await api.put(`/api/games/${game}`, entry(game));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    warned = false;
  } catch {
    // Say so once, not on every move; the next move tries again.
    if (!warned) useToastStore.getState().addToast('Your game could not be saved to your account. It will try again on your next move.', 'error');
    warned = true;
  } finally {
    inFlight -= 1;
  }
}

/** Sends every waiting save now (used when the page is left or hidden). */
export const sendAll = () => Promise.all(Object.keys(timers).map(send));

const EMPTY_STATS = { played: 0, wins: 0, streak: 0, maxStreak: 0, best: null };

export const getStats = (game) => ({ ...EMPTY_STATS, ...entry(game).stats });

/** Records a finished game. `better` says whether a higher or lower score is the best one. */
export function recordResult(game, win, score, better = 'high') {
  const s = getStats(game);
  s.played += 1;
  if (win) {
    s.wins += 1;
    s.streak += 1;
    s.maxStreak = Math.max(s.maxStreak, s.streak);
  } else {
    s.streak = 0;
  }
  if (score != null && (win || better === 'high')) {
    if (s.best == null || (better === 'high' ? score > s.best : score < s.best)) s.best = score;
  }
  entry(game).stats = s;
  queue(game);
  return s;
}
