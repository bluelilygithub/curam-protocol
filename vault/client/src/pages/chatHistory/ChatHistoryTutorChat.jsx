import React from 'react';
import SharedTutorChat from '../../components/tutor/TutorChat';
import { VoiceInputProvider } from '../../components/voiceInput/VoiceInput';

/**
 * The Chat History guide. The chat itself is the shared component (components/tutor/TutorChat.jsx); this file only supplies the wording
 * and endpoint. `onOpenTool(id)` switches the page to the list that holds the control (see historyTools.mjs). It cannot see any chat.
 * The page has no microphone provider of its own, so this wrapper adds one.
 */

const CONFIG = {
  endpoint: '/api/chat-history-tutor',
  guideId: 'chat-history',
  payloadKey: 'currentTool',
  name: 'Chat History guide',
  shortName: 'guide',
  subtitle: 'Ask how to find or get back a chat',
  intro: 'Hi! Tell me what you are looking for, in your own words: a chat from last week, a message you starred, a chat you deleted by mistake. I will point you at the right buttons, in order. I cannot see your chats.',
  starters: [
    'I deleted a chat by mistake',
    'Find a chat from last month',
    'Where are my starred messages?',
    'Move a quick chat into a project',
  ],
  // Status colours are deliberately outside the theme (see client/DESIGN.md).
  verdicts: {
    doable: { label: 'You can do this', color: '#16a34a' },
    partly: { label: 'Mostly, but one piece is missing', color: '#f59e0b' },
    missing: { label: 'Not in Chat History yet', color: '#f59e0b' },
    beyond: { label: 'Beyond Chat History', color: null },
  },
  buttonTip: 'Ask the Chat History guide. Tell it what you are looking for, by typing or talking, and it tells you which buttons to use. It cannot see your chats.',
  openTip: (label) => `Show ${label} in Chat History. This guide stays open so you can keep following the steps.`,
  busyText: 'Checking Chat History…',
  placeholder: 'Type or tap the mic: what are you looking for? (Enter sends, Shift+Enter adds a line)',
  inputLabel: 'Ask the Chat History guide',
  errorText: 'The Chat History guide could not answer just now.',
  wideKey: 'vault:chat-history-guide:wide',
};

export default function ChatHistoryTutorChat({ currentTool, onOpenTool }) {
  return (
    <VoiceInputProvider lang="en-AU">
      <SharedTutorChat config={CONFIG} current={currentTool} onOpen={onOpenTool} />
    </VoiceInputProvider>
  );
}
