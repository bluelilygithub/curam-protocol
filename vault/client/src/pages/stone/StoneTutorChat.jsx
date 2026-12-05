import React from 'react';
import SharedTutorChat from '../../components/tutor/TutorChat';
import { VoiceInputProvider } from '../../components/voiceInput/VoiceInput';

/**
 * The Stone Visualiser guide. The chat is the shared component (components/tutor/TutorChat.jsx); this file supplies the wording and
 * endpoint. `onOpenTool(id)` asks the framed visualiser to scroll to that panel section (see stoneTools.mjs). It sees nothing on screen.
 */

const CONFIG = {
  endpoint: '/api/stone-tutor',
  guideId: 'stone',
  payloadKey: 'currentTool',
  name: 'Stone Visualiser guide',
  shortName: 'guide',
  subtitle: 'Ask how to show a slab, edge or view',
  intro: 'Hi! Tell me what you want to see, in your own words: the veins over a mitred edge, a rounded corner, a darker light. I will point you to the right controls. I cannot see the screen.',
  starters: [
    'How do I pick where the veins fall?',
    'Show a mitred apron with a round corner',
    'Which light shows the edge best?',
    'How do I send this view to a client?',
  ],
  // Status colours are deliberately outside the theme (see client/DESIGN.md).
  verdicts: {
    doable: { label: 'You can do this', color: '#16a34a' },
    partly: { label: 'Mostly, but one piece is missing', color: '#f59e0b' },
    missing: { label: 'Not in the visualiser yet', color: '#f59e0b' },
    beyond: { label: 'Beyond the visualiser', color: null },
  },
  buttonTip: 'Ask the Stone Visualiser guide how to show a slab, edge or view, by typing or talking. It cannot see the screen.',
  openTip: (label) => `Show ${label} in the panel. This chat stays open so you can keep following the steps.`,
  busyText: 'Checking the visualiser…',
  placeholder: 'Type or tap the mic: what do you want to see? (Enter sends, Shift+Enter adds a line)',
  inputLabel: 'Ask the Stone Visualiser guide',
  errorText: 'The Stone Visualiser guide could not answer just now.',
  wideKey: 'vault:stone-guide:wide',
};

export default function StoneTutorChat({ currentTool, onOpenTool, openSignal }) {
  return (
    <VoiceInputProvider lang="en-AU">
      <SharedTutorChat config={CONFIG} current={currentTool} onOpen={onOpenTool} openSignal={openSignal} />
    </VoiceInputProvider>
  );
}
