import React from 'react';
import SharedTutorChat from '../../components/tutor/TutorChat';
import { VoiceInputProvider } from '../../components/voiceInput/VoiceInput';

/**
 * The Games guide. The chat itself is the shared component (components/tutor/TutorChat.jsx); this file only supplies the wording and
 * endpoint. `onOpenTool(id)` opens a game or the front page (see gamesTools.mjs). It cannot see any game, answer or score.
 */

const CONFIG = {
  endpoint: '/api/games-tutor',
  guideId: 'games',
  payloadKey: 'currentTool',
  name: 'Games guide',
  shortName: 'guide',
  subtitle: 'Tell me what you feel like playing',
  intro: 'Hi! Tell me what you feel like playing or what you want to do, in your own words: a quick word game, something against the computer, how a game works, or where your stats are. I will point you at the right game and buttons, or tell you plainly if Games cannot do it.',
  starters: [
    'A quick word game',
    'Something to play against the computer',
    'How do I undo in 2048?',
    'Where are my stats?',
  ],
  // Status colours are deliberately outside the theme (see client/DESIGN.md).
  verdicts: {
    doable: { label: 'You can do this', color: '#16a34a' },
    partly: { label: 'Mostly, but one piece is missing', color: '#f59e0b' },
    missing: { label: 'Not in Games yet', color: '#f59e0b' },
    beyond: { label: 'Beyond Games', color: null },
  },
  buttonTip: 'Ask the Games guide. Say what you feel like playing or want to do, by typing or talking, and it points you at the right game and buttons. It cannot see your games or scores.',
  openTip: (label) => `Open ${label}. This chat stays open so you can keep following the steps.`,
  busyText: 'Checking Games…',
  placeholder: 'Type or tap the mic: what would you like to play or do? (Enter sends, Shift+Enter adds a line)',
  inputLabel: 'Ask the Games guide',
  errorText: 'The Games guide could not answer just now.',
  wideKey: 'vault:games-guide:wide',
};

export default function GamesTutorChat({ currentTool, onOpenTool }) {
  return (
    <VoiceInputProvider lang="en-AU">
      <SharedTutorChat config={CONFIG} current={currentTool} onOpen={onOpenTool} />
    </VoiceInputProvider>
  );
}
