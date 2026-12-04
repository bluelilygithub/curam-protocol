import Shepherd from 'shepherd.js';
import 'shepherd.js/dist/css/shepherd.css';
import './goalsTour.css';

export const TOUR_KEY = 'vault_tour_games_completed';

const TOTAL_STEPS = 5;

function injectStepCounter(stepIndex) {
  requestAnimationFrame(() => {
    const el = document.querySelector('.shepherd-element.vault-tour');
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

// A step whose target is not on screen is shown in the middle instead.
function safeBeforeShow(tour, stepId, selector) {
  if (!document.querySelector(selector)) {
    const step = tour.getById(stepId);
    if (step) step.options.attachTo = undefined;
  }
}

/** The Games tour. It points at the front page of game cards; what is inside a game is described in words. */
export function startGamesTour() {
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

  const btnSecondary = (text, action) => ({ text, action, classes: 'vault-tour-btn-secondary' });
  const btnBack = () => btnSecondary('← Back', () => tour.back());
  const btnNext = { text: 'Next →', action: () => tour.next() };
  const before = (stepId, selector) => () => { safeBeforeShow(tour, stepId, selector); };

  tour.addStep({
    id: 'games-welcome',
    title: 'Games — Quick Tour',
    text: 'Seven puzzle games: four word games, and three board and number games. They work on your phone and your PC, and your progress follows you between them.',
    when: { show() { injectStepCounter(1); } },
    buttons: [btnSecondary('Skip Tour', () => tour.cancel()), { text: 'Start Tour →', action: () => tour.next() }],
  });

  tour.addStep({
    id: 'games-cards',
    title: 'Pick a game',
    text: 'Each card opens a game. Under its name you can see how many times you have played it and your best so far.',
    attachTo: { element: '[data-tour="games-cards"]', on: 'top' },
    beforeShowPromise: () => Promise.resolve(before('games-cards', '[data-tour="games-cards"]')()),
    when: { show() { injectStepCounter(2); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'games-inside',
    title: 'Inside a game',
    text: 'Every game has the same buttons at the top: the arrow goes back to all games, ? explains how to play (and the keyboard keys), the chart shows your stats, and New game starts again. Some games also have a row of choices, such as Daily or Practice, or the computer\'s level.',
    when: { show() { injectStepCounter(3); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'games-saved',
    title: 'Saved to your account',
    text: 'A game in progress, your choices and your stats are saved to your Vault account a moment after each move. Start a game on your phone and carry on on your PC. There is no Save button to press.',
    when: { show() { injectStepCounter(4); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'games-guide',
    title: 'Ask the guide',
    text: 'Not sure what to play? The round guide button at the bottom right lets you say what you feel like, and it suggests a game and opens it for you.',
    when: { show() { injectStepCounter(5); } },
    buttons: [
      btnBack(),
      { text: 'Finish Tour ✓', action() { try { localStorage.setItem(TOUR_KEY, '1'); } catch (_) { /* ignore */ } tour.complete(); } },
    ],
  });

  tour.on('cancel', () => { try { localStorage.setItem(TOUR_KEY, '1'); } catch (_) { /* ignore */ } });
  tour.start();
  return tour;
}
