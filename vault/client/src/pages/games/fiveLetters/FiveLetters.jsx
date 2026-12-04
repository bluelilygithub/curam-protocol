import { useCallback, useEffect, useMemo, useState } from 'react';
import Skeleton from '../../../components/Skeleton';
import Tooltip from '../../../components/Tooltip';
import { GameShell, Segmented } from '../GameShell';
import { load, save, recordResult } from '../gameStore';
import { ignoreKey } from '../gameKeys';
import { todayKey } from '../rng.mjs';
import { loadAnswers5, loadGuesses5 } from '../words';
import { useAsync } from '../useAsync';
import { dailyAnswer, isValidGuess, keyStates, MAX_GUESSES, scoreGuess, WORD_LENGTH } from './fiveLettersLogic.mjs';
import './five-letters.css';

const KEYS = ['qwertyuiop', 'asdfghjkl', '⏎zxcvbnm⌫'];
const ID = 'five-letters';

export default function FiveLetters() {
  const lists = useAsync(async () => {
    const [answers, guesses] = await Promise.all([loadAnswers5(), loadGuesses5()]);
    return { answers, valid: new Set([...guesses, ...answers]) };
  });
  const [mode, setMode] = useState(() => load(ID, 'mode', 'daily'));
  const [game, setGame] = useState(null);
  const [input, setInput] = useState('');
  const [message, setMessage] = useState('');
  const [shake, setShake] = useState(false);
  const [revealRow, setRevealRow] = useState(-1);

  // Load (or start) the game for the chosen mode once the word lists are ready.
  useEffect(() => {
    if (!lists) return;
    save(ID, 'mode', mode);
    const today = todayKey();
    let g = load(ID, mode, null);
    if (mode === 'daily' && g?.date !== today) g = { answer: dailyAnswer(lists.answers, today), guesses: [], recorded: false, date: today };
    if (mode === 'practice' && !g) g = newPractice(lists.answers);
    setGame(g);
    setInput('');
    setMessage('');
    setRevealRow(-1);
  }, [lists, mode]);

  const update = (g) => { setGame(g); save(ID, mode, g); };
  const won = !!game && game.guesses.at(-1) === game.answer;
  const over = !!game && (won || game.guesses.length >= MAX_GUESSES);

  const submit = useCallback(() => {
    if (!game || !lists || over) return;
    if (input.length < WORD_LENGTH) return flash('Not enough letters');
    if (!isValidGuess(input, lists.valid)) return flash('Not in word list');
    const guesses = [...game.guesses, input];
    const win = input === game.answer;
    const done = win || guesses.length >= MAX_GUESSES;
    if (done && !game.recorded) recordResult(ID, win, win ? guesses.length : undefined, 'low');
    update({ ...game, guesses, recorded: game.recorded || done });
    setRevealRow(guesses.length - 1);
    setInput('');
    setMessage(win ? ['Genius!', 'Magnificent!', 'Impressive!', 'Splendid!', 'Great!', 'Phew!'][guesses.length - 1]
      : done ? `The word was ${game.answer.toUpperCase()}` : '');

    function flash(text) {
      setMessage(text);
      setShake(true);
      setTimeout(() => setShake(false), 450);
    }
  }, [game, lists, input, over]); // eslint-disable-line react-hooks/exhaustive-deps

  const press = useCallback((key) => {
    if (over) return;
    if (key === '⏎' || key === 'enter') return submit();
    if (key === '⌫' || key === 'backspace') return setInput((s) => s.slice(0, -1));
    if (/^[a-z]$/.test(key)) { setMessage(''); setInput((s) => (s.length < WORD_LENGTH ? s + key : s)); }
  }, [over, submit]);

  useEffect(() => {
    const onKey = (e) => {
      if (ignoreKey(e)) return;
      const k = e.key.toLowerCase();
      if (k !== 'enter' && k !== 'backspace' && !/^[a-z]$/.test(k)) return;
      e.preventDefault(); // otherwise Enter also presses the button that still has focus (the last key tapped, or New game)
      press(k);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [press]);

  const states = useMemo(() => (game ? keyStates(game.guesses, game.answer) : {}), [game]);

  const newGame = () => {
    if (!lists) return;
    const g = newPractice(lists.answers);
    if (mode === 'practice') { update(g); setInput(''); setMessage(''); setRevealRow(-1); }
    else { save(ID, 'practice', g); setMode('practice'); }
  };

  return (
    <GameShell gameId={ID} title="Five Letters" onNew={newGame} bestLabel="Fewest guesses" newTip="Start a new practice word (today's daily word stays where you left it)."
      toolbar={<Segmented label="Mode" value={mode} onChange={setMode}
        options={[
          { value: 'daily', label: 'Daily', tip: "Today's word: the same for everyone on the same date. One per day." },
          { value: 'practice', label: 'Practice', tip: 'Unlimited random words, as many as you like.' },
        ]} />}
      howTo={<>
        <p>Guess the hidden 5-letter word in 6 tries. Each guess must be a real word.</p>
        <ul>
          <li><b className="fl-good-text">Green</b>: right letter, right spot.</li>
          <li><b className="fl-near-text">Yellow</b>: in the word, wrong spot.</li>
          <li><b>Grey</b>: not in the word.</li>
        </ul>
        <p><b>Daily</b> is the same word for everyone today. <b>Practice</b> gives unlimited random words.</p>
        <p>Type on your keyboard or tap the keys. Enter submits, Backspace deletes.</p>
      </>}>
      {!game ? <div className="w-full max-w-md pt-6"><Skeleton lines={4} label="Loading words…" /></div> : <>
        <p className="gm-status" role="status">{message}</p>
        <div className="fl-board">
          {Array.from({ length: MAX_GUESSES }, (_, r) => {
            const guess = game.guesses[r];
            const word = guess ?? (r === game.guesses.length ? input : '');
            const scored = guess ? scoreGuess(guess, game.answer) : null;
            return (
              <div key={r} className={`fl-row${shake && r === game.guesses.length ? ' shake' : ''}${won && r === game.guesses.length - 1 ? ' win' : ''}`}>
                {Array.from({ length: WORD_LENGTH }, (_, c) => (
                  <div key={c}
                    className={`fl-tile${word[c] ? ' filled' : ''}${scored ? ` ${scored[c]}` : ''}${scored && r === revealRow ? ' reveal' : ''}`}
                    style={{ animationDelay: scored && r === revealRow ? `${c * 0.25}s` : won && r === game.guesses.length - 1 ? `${1.4 + c * 0.1}s` : undefined }}>
                    {word[c] ?? ''}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
        {over && (
          <Tooltip text="Start a random practice word.">
            <button type="button" className="gm-btn primary" onClick={newGame}>Play a practice word</button>
          </Tooltip>
        )}
        <div className="fl-keys">
          {KEYS.map((row) => (
            <div key={row} className="fl-keyrow">
              {[...row].map((k) => (
                <button key={k} className={`fl-key ${states[k] ?? ''}${k === '⏎' || k === '⌫' ? ' wide' : ''}`}
                  onClick={() => press(k)} aria-label={k === '⏎' ? 'Enter' : k === '⌫' ? 'Backspace' : k}>
                  {k === '⏎' ? 'Enter' : k}
                </button>
              ))}
            </div>
          ))}
        </div>
      </>}
    </GameShell>
  );
}

function newPractice(answers) {
  return { answer: answers[Math.floor(Math.random() * answers.length)], guesses: [], recorded: false };
}
