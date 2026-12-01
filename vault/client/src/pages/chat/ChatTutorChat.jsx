import React from 'react';
import SharedTutorChat from '../../components/tutor/TutorChat';
import { VoiceInputProvider } from '../../components/voiceInput/VoiceInput';

/**
 * The Chat guide. The chat itself is the shared component (components/tutor/TutorChat.jsx, also used by Graphics, Video Tools and the
 * rest); this file only supplies the wording and endpoint. `onOpenTool(id)` opens or points at the control on the Chat page (see
 * chatTools.mjs). It cannot see any chat, file or note. The Chat page has no microphone provider of its own, so this wrapper adds one.
 */

const CONFIG = {
  endpoint: '/api/chat-tutor',
  guideId: 'chat',
  payloadKey: 'currentTool',
  name: 'Chat guide',
  shortName: 'guide',
  subtitle: 'Ask how to do something in Chat',
  intro: 'Hi! Tell me what you want to do in Chat, in your own words: have it read a PDF, use a different model, find an old chat, save a reply. I will point you at the right buttons, in order. If Chat cannot do it, I will say so. I cannot see your chats.',
  starters: [
    'Make the chat read a PDF',
    'Find a chat from last week',
    'Save this conversation to my notes',
    'Make answers cheaper for a long chat',
  ],
  // Status colours are deliberately outside the theme (see client/DESIGN.md).
  verdicts: {
    doable: { label: 'You can do this', color: '#16a34a' },
    partly: { label: 'Mostly, but one piece is missing', color: '#f59e0b' },
    missing: { label: 'Not in Chat yet', color: '#f59e0b' },
    beyond: { label: 'Beyond Chat', color: null },
  },
  buttonTip: 'Ask the Chat guide. Tell it what you want to do, by typing or talking, and it tells you which buttons to use and in what order. It cannot see your chats.',
  openTip: (label) => `Show ${label} in Chat. This guide stays open so you can keep following the steps.`,
  busyText: 'Checking Chat…',
  placeholder: 'Type or tap the mic: what do you want to do? (Enter sends, Shift+Enter adds a line)',
  inputLabel: 'Ask the Chat guide',
  errorText: 'The Chat guide could not answer just now.',
  wideKey: 'vault:chat-guide:wide',
};

export default function ChatTutorChat({ currentTool, onOpenTool }) {
  return (
    <VoiceInputProvider lang="en-AU">
      <SharedTutorChat config={CONFIG} current={currentTool} onOpen={onOpenTool} />
    </VoiceInputProvider>
  );
}
