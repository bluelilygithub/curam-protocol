import Shepherd from 'shepherd.js';
import 'shepherd.js/dist/css/shepherd.css';
import './goalsTour.css';

export const TOUR_KEY = 'vault_tour_plans_completed';

const TOTAL_STEPS = 10;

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

// A step whose target is not on screen (the list of plans when there are none yet, or anything inside an opened plan while the list is
// showing) is shown in the middle instead.
function safeBeforeShow(tour, stepId, selector) {
  if (!document.querySelector(selector)) {
    const step = tour.getById(stepId);
    if (step) step.options.attachTo = undefined;
  }
}

/** The Plans tour. It points at things on the list page, which is always there; what is inside an opened plan is described in words. */
// `templatesOn`: the admin's Plan templates switch; while it is off the tour never mentions templates.
export function startPlansTour(templatesOn = false) {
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
    id: 'plans-welcome',
    title: 'Plans — Quick Tour',
    text: 'A plan is a list of steps with a length in working days, and which steps wait on which. Plans works out the dates and tells you whether it all finishes in time. Your plans are saved to your account and nobody else can see them.',
    when: { show() { injectStepCounter(1); } },
    buttons: [btnSecondary('Skip Tour', () => tour.cancel()), { text: 'Start Tour →', action: () => tour.next() }],
  });

  tour.addStep({
    id: 'plans-menu',
    title: 'The menu',
    text: 'New plan is at the top: it asks for a name and a start or finish date (Use today fills one in), and the client if you switch on This is client work. Below are your plans in lists (Active, Over its finish date, Draft, Done, Archived, All plans) and one list per client. What do you want to do? shows job tiles. Inside a plan the menu stays, so another plan is one click away.',
    attachTo: { element: '[data-tour="plans-menu"]', on: 'right' },
    beforeShowPromise: () => Promise.resolve(before('plans-menu', '[data-tour="plans-menu"]')()),
    when: { show() { injectStepCounter(2); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-list',
    title: 'Your plans',
    text: 'The list chosen in the menu. Each plan shows how many steps are done, its dates, and how far it is over its finish date if it is. Click its name to open it. Delete asks first, and an Undo button appears; a deleted plan waits 30 days in the recycle bin. A plan made from a diagram is also reachable from the diagram: its Make a plan button then says In a plan.',
    attachTo: { element: '[data-tour="plans-list"]', on: 'top' },
    beforeShowPromise: () => Promise.resolve(before('plans-list', '[data-tour="plans-list"]')()),
    when: { show() { injectStepCounter(3); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-timeline',
    title: 'The timeline',
    text: 'Inside a plan, the timeline sits above the steps and draws every step as a bar, with an arrow for each waits-on link. Drag a bar to move a step, or drag its right edge to change its length. Week, Month and Quarter change how much fits on screen.',
    when: { show() { injectStepCounter(4); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-steps',
    title: 'Steps and lengths',
    text: 'Inside a plan, press Add step and give each a length in working days and what it waits on. Press the pencil on a step to change it: Split there turns it into two steps. Select, above the steps, lets you tick steps and Join them into one. Both can be undone for 10 seconds. A milestone has no length and shows as a diamond.',
    when: { show() { injectStepCounter(5); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-fit',
    title: 'Does it fit?',
    text: 'The line under the dates says whether the steps finish by your Finish by date: fits, fits with days to spare, or over by some working days. When it is over it names the steps that drive the finish and offers to move the finish date. It never changes your lengths for you. Under it, Things to check lists anything worth a look, such as steps linked to nothing. To hold a step on a day, use Pin to a date in Edit step.',
    when: { show() { injectStepCounter(6); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-calendar',
    title: 'Holidays, lag and the critical path',
    text: 'New plans skip Queensland public holidays; in Plan settings you can add the Brisbane Ekka day, a Christmas shutdown or your own shutdowns, and a message says how far the finish moved. Days not worked are shaded on the timeline. On a waits-on link you can add extra days (a lag, such as drying or approval time) or a negative number to overlap (a lead). Each step shows its slack: steps marked Critical have none, so a day lost there is a day added to the finish.',
    when: { show() { injectStepCounter(7); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-draft',
    title: 'Draft with AI',
    text: 'Draft with AI, in the menu, turns a written outline (and files such as drawings) into steps. The AI asks a few questions you can skip, then proposes steps with lengths marked as estimates. Untick, edit, join or split them, watch the finish date, and press Create plan. Nothing is added before that, and the AI never sends anything to Tasks.',
    when: { show() { injectStepCounter(8); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-templates',
    title: templatesOn ? 'Templates and reordering' : 'Reordering steps',
    text: `${templatesOn ? 'Save as template, at the top of a plan, keeps its shape to reuse: steps, lengths, links and calendar rules, without the client or dates. In New plan, Start from picks a template and previews the finish and each pinned step\'s day. ' : ''}Inside a plan, the arrows on each row (or dragging by the handle on a computer) change the order, and Group in Edit step moves a step into a group. The order changes no date.`,
    when: { show() { injectStepCounter(9); } },
    buttons: [btnBack(), btnNext],
  });

  tour.addStep({
    id: 'plans-tasks',
    title: 'Tasks and diagrams',
    text: 'The checklist button on a step (or Send all to Tasks) makes real tasks from it. In Diagrams, Make a plan turns a flowchart into a plan.',
    when: { show() { injectStepCounter(10); } },
    buttons: [
      btnBack(),
      { text: 'Finish Tour ✓', action() { try { localStorage.setItem(TOUR_KEY, '1'); } catch (_) { /* ignore */ } tour.complete(); } },
    ],
  });

  tour.on('cancel', () => { try { localStorage.setItem(TOUR_KEY, '1'); } catch (_) { /* ignore */ } });
  tour.start();
  return tour;
}
