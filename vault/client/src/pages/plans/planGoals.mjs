// The "What do you want to do?" job tiles on the Plans start screen (shared look: components/JobStart.jsx). Each job does one thing:
// `newPlan` opens the New plan form, `view` opens one of the lists in the menu. `steps` name controls from GUIDE_TOOLS (plansTools.mjs)
// and are only shown on the tile.
//
//   node client/src/pages/plans/planGoals.test.mjs   (checks every step and list is real)

export const PLAN_GOALS = [
  {
    id: 'start',
    title: 'Plan a new piece of work',
    blurb: 'Name it, say when it starts or must finish, then add the steps.',
    icon: 'plus',
    newPlan: true,
    steps: [
      { tool: 'new', note: 'Give it a name and a start or finish date (Use today fills one in). Switch on This is client work to file it under a client.' },
      { tool: 'steps', note: 'Add the steps, how long each takes and what each waits on.' },
    ],
  },
  {
    id: 'draft',
    title: 'Draft a plan from a brief',
    blurb: 'Describe the work and add any files; the AI asks a few questions and drafts the steps for you to check.',
    icon: 'sparkles',
    draft: true,
    steps: [
      { tool: 'draft-brief', note: 'Describe the work, add drawings or documents, and the dates if you know them.' },
      { tool: 'draft-review', note: 'Answer or skip the questions, then tick, edit and keep the steps you want, and press Create plan.' },
    ],
  },
  {
    id: 'template',
    templates: true, // shown only while the admin's Plan templates switch is on
    title: 'Start from a template',
    blurb: 'Reuse a plan shape you saved: its steps, lengths, links and calendar rules.',
    icon: 'copy',
    view: 'templates',
    steps: [
      { tool: 'templates', note: 'Templates opens: press Use on the one you want.' },
      { tool: 'from-template', note: 'Give the plan a name and a start date; the preview shows the finish and the day each pinned step lands on.' },
    ],
  },
  {
    id: 'active',
    title: 'Carry on with a plan',
    blurb: 'The plans under way, newest change first.',
    icon: 'play',
    view: 'active',
    steps: [
      { tool: 'list', note: 'Active opens: click a plan to open it.' },
      { tool: 'editor', note: 'Change steps, tick them off, or send them to Tasks.' },
    ],
  },
  {
    id: 'over',
    title: 'See what is running late',
    blurb: 'Plans whose steps now finish after their Finish by date.',
    icon: 'alert-triangle',
    view: 'over',
    steps: [
      { tool: 'list', note: 'Over its finish date opens, with how many working days each is over.' },
      { tool: 'fit', note: 'Open one: the line under its dates names the steps that drive the finish and offers a fix.' },
    ],
  },
  {
    id: 'client',
    title: 'Look at a client\'s plans',
    blurb: 'Every plan filed under one client, from the Clients part of the menu.',
    icon: 'briefcase',
    view: 'all',
    steps: [
      { tool: 'menu', note: 'All plans opens; pick the client under Clients in the menu on the left.' },
      { tool: 'list', note: 'Click a plan to open it.' },
    ],
  },
];
