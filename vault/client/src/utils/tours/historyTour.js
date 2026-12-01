import Shepherd from 'shepherd.js';
import 'shepherd.js/dist/css/shepherd.css';
import './goalsTour.css';

export const TOUR_KEY = 'vault_tour_chat_history_completed';

const TOTAL_STEPS = 5;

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

/** The Chat History tour. goTab(id) shows that list ('history' | 'bookmarks' | 'deleted'). Nothing is opened, moved or restored. */
export function startHistoryTour(goTab = () => {}) {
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
  // A step whose target is not on screen (a narrow window) is shown in the middle instead of failing.
  const step = (n, id, selector, on, title, text) => tour.addStep({
    id, title, text,
    attachTo: { element: selector, on },
    beforeShowPromise: () => new Promise((resolve) => {
      goTab('history');
      setTimeout(() => {
        if (!document.querySelector(selector)) { const s = tour.getById(id); if (s) s.options.attachTo = undefined; }
        resolve();
      }, 300);
    }),
    when: { show() { injectStepCounter(n); } },
    buttons: [btnBack, btnNext],
  });

  tour.addStep({
    id: 'history-welcome',
    title: 'Chat History: a quick tour',
    text: 'Chat History lists every chat you have had, the messages you bookmarked, and chats you deleted. This tour shows where everything is. Nothing is opened, moved or restored during the tour.',
    when: { show() { injectStepCounter(1); } },
    buttons: [{ text: 'Skip tour', action: () => tour.cancel(), classes: 'vault-tour-btn-secondary' }, { text: 'Start tour →', action: () => tour.next() }],
  });

  step(2, 'history-menu', '[data-tour="chat-history-menu"]', 'right',
    'Three lists and New chat',
    'All chats lists every chat. Bookmarks has the messages you starred inside a chat. Deleted lets you restore a chat for 30 days after deleting it. New chat starts one. Hover any item for what it does.');

  step(3, 'history-periods', '[data-tour="history-periods"]', 'bottom',
    'Pick a time period',
    'Today, Last 7 days, This month and so on, or Custom for your own dates. All time shows everything.');

  step(4, 'history-filter', '[data-tour="history-filter"]', 'bottom',
    'Filter by words',
    'Type a few words to keep the chats whose name, project or last message contains them. Press a chat to open it where you left it. A Quick chat has a Move button to put it in a project.');

  tour.addStep({
    id: 'history-guide',
    title: 'Not sure? Ask the guide',
    text: 'The round button at the bottom right is the Chat History guide. Tell it what you are looking for and it points at the right buttons. It cannot see your chats. The (i) beside the title explains how Chat History works.',
    when: { show() { injectStepCounter(5); } },
    buttons: [btnBack, { text: 'Finish tour ✓', action() { done(); tour.complete(); } }],
  });

  tour.on('cancel', done);
  tour.start();
  return tour;
}
