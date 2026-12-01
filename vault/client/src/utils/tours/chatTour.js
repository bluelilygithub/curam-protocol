import Shepherd from 'shepherd.js';
import 'shepherd.js/dist/css/shepherd.css';
import './goalsTour.css';

export const TOUR_KEY = 'vault_tour_chat_completed';

const TOTAL_STEPS = 6;

function injectStepCounter(stepIndex) {
  requestAnimationFrame(() => {
    const el = document.querySelector('.shepherd-element.vault-tour:not([hidden])') || document.querySelector('.shepherd-element.vault-tour');
    if (!el) return;
    let counter = el.querySelector('.vault-tour-step-count');
    if (!counter) {
      counter = document.createElement('div');
      counter.className = 'vault-tour-step-count';
      const footer = el.querySelector('.shepherd-footer');
      if (footer) footer.parentNode.insertBefore(counter, footer);
    }
    counter.textContent = `Step ${stepIndex} of ${TOTAL_STEPS}`;
  });
}

/** The Chat tour. Nothing is sent, changed or deleted during it. A step whose target is not on screen is shown in the middle. */
export function startChatTour() {
  if (Shepherd.activeTour) Shepherd.activeTour.cancel();

  const tour = new Shepherd.Tour({
    useModalOverlay: true,
    exitOnEsc: true,
    keyboardNavigation: true,
    defaultStepOptions: {
      scrollTo: { behavior: 'smooth', block: 'center' },
      cancelIcon: { enabled: true },
      classes: 'vault-tour',
    },
  });

  const done = () => { try { localStorage.setItem(TOUR_KEY, '1'); } catch { /* private window */ } };
  const btnBack = { text: '← Back', action: () => tour.back(), classes: 'vault-tour-btn-secondary' };
  const btnNext = { text: 'Next →', action: () => tour.next() };
  const step = (n, id, selector, on, title, text, buttons) => tour.addStep({
    id, title, text,
    attachTo: document.querySelector(selector) ? { element: selector, on } : undefined,
    when: { show() { injectStepCounter(n); } },
    buttons: buttons || [btnBack, btnNext],
  });

  tour.addStep({
    id: 'chat-welcome',
    title: 'Chat: a quick tour',
    text: 'Chat is where you talk with the AI assistant: a Quick chat about anything, or a chat inside a project that reads the project\'s files. This tour shows where everything is. Nothing is sent during the tour.',
    when: { show() { injectStepCounter(1); } },
    buttons: [{ text: 'Skip tour', action: () => tour.cancel(), classes: 'vault-tour-btn-secondary' }, { text: 'Start tour →', action: () => tour.next() }],
  });

  step(2, 'chat-menu', '[data-tour="chat-menu"]', 'right',
    'Everything in one list',
    'New chat and Chat History find chats. This chat gives the chat files and web pages to read and opens its settings. Keep and share names, stars, summarises, saves, downloads or deletes the chat that is open. Hover any item for what it does.');

  step(3, 'chat-recent', '[data-tour="chat-recent"]', 'right',
    'Your recent chats',
    'The latest chats in this place (Quick chat or this project). Press one to open it. The search box at the top of the list filters them by name; Chat History has every chat.');

  step(4, 'chat-compose', '[data-tour="chat-compose"]', 'top',
    'Write your message',
    'Type here, or press the microphone and speak. Enter sends; Shift+Enter starts a new line. Type @ to add a file, an email, a calendar event or a web search. The upload and link buttons attach a file or a web page.');

  step(5, 'chat-settings', '[data-tour="chat-settings"]', 'bottom',
    'Chat settings',
    'The model (when your workspace lets you choose), temperature, Web search, My notes, Reasoning, the read-aloud voice, and Export / Share.');

  tour.addStep({
    id: 'chat-guide',
    title: 'Not sure? Ask the guide',
    text: 'The round button at the bottom right is the Chat guide. Tell it what you want to do and it points at the right buttons, in order. It cannot see your chats. The (i) beside the Chat title explains how Chat works.',
    when: { show() { injectStepCounter(6); } },
    buttons: [btnBack, { text: 'Finish tour ✓', action() { done(); tour.complete(); } }],
  });

  tour.on('cancel', done);
  tour.start();
  return tour;
}
