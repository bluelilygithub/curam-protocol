// What the Plans page shows: its two views (the list of plans and one plan), the hover text for them, the words in the (i) box, and every
// control the guide (the round button) can point at. The ids are the guide's catalogue (server/services/plansTutor.js);
// `node server/services/plansTutor.test.js` fails if the two lists drift apart. `tool` is the view the guide's Open button shows.

export const PLAN_TOOLS = [
  { id: 'list', label: 'Your plans', group: 'Your plans', icon: 'gantt-chart' },
  { id: 'editor', label: 'One plan', group: 'One plan', icon: 'list-checks' },
];

export const GROUPS = ['Your plans', 'One plan'];

export const GROUP_TIPS = {
  'Your plans': 'Start a new plan and see every plan you have: open one, or delete one.',
  'One plan': 'A single plan: its dates, its steps with their lengths and what each waits on, and the timeline that draws them.',
};

export const TOOL_TIPS = {
  list: 'Your plans, in the list chosen in the menu on the left. Click one to open it.',
  editor: 'One plan: set the dates, add steps, say how long each takes and which ones wait on others. The timeline below draws it.',
};

// One short line under the page title for the open view.
export const TOOL_BLURBS = {
  list: 'Steps with dates, and which ones wait on which, drawn as a timeline.',
  start: 'Pick a job, choose a list on the left, or ask the guide (round button, bottom right).',
  editor: 'Add steps, give each a length, and say which wait on others.',
};

// The longer text for the (i) "How Plans work" box.
// The admin's Plan templates switch: while it is off these guide tools and the "Templates" (i) section are left out everywhere.
export const TEMPLATE_TOOL_IDS = ['templates', 'from-template', 'save-template'];
export const howItWorks = (templatesOn) => HOW_IT_WORKS.filter(([heading]) => templatesOn || heading !== 'Templates');

export const HOW_IT_WORKS = [
  ['Steps and lengths', 'A plan is a list of steps. Say what each step involves (the work, who does it, what it needs) and give it a length in working days (one if you leave it alone). What it involves is copied into the task if you send the step to Tasks. When you add a step it waits on the one added just before at the same level; choose another, or Nothing. A step with a length of zero is a milestone: a point in time, such as a sign-off, shown as a diamond.'],
  ['Start, finish by and length', 'Give any two and Plans fills in the third. A start date plus the step lengths gives the finish. A finish-by date plus the lengths, with no start, suggests the start. With all three it says whether the steps fit, and by how many working days they run over if they do, with a button to move the finish date and, when a pinned step makes it late, one to unpin that step. It never shrinks your lengths by itself.'],
  ['Waits on', 'A step that waits on another starts the working day after it ends. Steps that wait on nothing start together on the first day. A milestone lands on the day the step before it ends, so it adds no day. Steps cannot wait on each other in a circle.'],
  ['Pin a step to a day', 'A step starts automatically after the steps it waits on. In Edit step, Pin to a date holds it on a day you choose. If a step it waits on runs past that day, the step is marked as clashing, with a line saying which step ends too late and when it could start; the date is kept, not moved. Unpin lets it start as soon as it can again.'],
  ['Groups', 'Add a sub-step inside a step and that step becomes a group: it has no length of its own and spans its sub-steps. A step that waits on something, or is waited on, cannot become a group; link its sub-steps instead.'],
  ['The menu', 'On the left: New plan, then your plans in lists (Active, Over its finish date, Draft, Done, Archived, All plans) and one list per client. What do you want to do? shows job tiles. Inside a plan the menu stays, so another plan is one click away.'],
  ['A new plan', 'A plan needs a name and a start or a finish date (Use today fills one in). Switch on This is client work to file it under a client; the client is then required. Starting from a client\'s page switches it on for you.'],
  ['Draft with AI', 'Draft with AI (in the menu, on the New plan form, or the Draft a plan from a brief tile) turns a written outline into steps. Describe the work, add files such as drawings or a scope document (each has a Send to AI tick, so you can hold one back), and answer or skip up to six questions. The AI then proposes steps with lengths, links and groups, and says what it assumed. You tick, edit, join and split them, see the finish date change as you go, and press Create plan. Nothing is added to your plans before that, and the AI never sends anything to Tasks. Unused drafts are removed after 30 days.'],
  ['Estimates', 'A length the AI proposed is marked as an estimate (≈ and an estimate tag, with its range on hover, and (est.) on the timeline). Set the days yourself in Edit step and it becomes your own figure. A task sent from an estimated step says so in its notes.'],
  ['Templates', 'Save as template, at the top of a plan, keeps its shape to reuse: steps, groups, milestones, lengths, links with lags, and the calendar rules (working week, public holidays, shutdowns as the same days every year). It leaves out the client, the dates, statuses and Tasks; what each step involves is left out for a client plan unless you tick it. A pinned step keeps its working day from the start. To use one, choose it under Start from in New plan (or press Use on it): a preview shows the finish and the day each pinned step lands on, worked out for the new plan\'s own years. Templates never show in your lists, the calendar, the attention list or Tasks.'],
  ['Reordering', 'Drag a step by its handle (on a computer), or use the up and down arrows on its row, to change its place among the steps at its level; a group moves with its sub-steps. Group, in Edit step, puts a step inside a group or takes it out. The order changes no date: dates come from what each step waits on.'],
  ['Split and join', 'Split (in Edit step) turns one step into two: the first keeps what it waits on, the second takes what waits on it and waits on the first; you choose how the days are shared. Select, above the steps, lets you tick steps and Join them: steps one after another add their days, steps side by side keep the longest, and links from outside are kept. A pinned step or one already in Tasks is asked about, never dropped. Both can be undone for 10 seconds.'],
  ['Holidays and shutdowns', 'New plans skip Queensland public holidays, worked out from the gazetted rules, including the extra days when Christmas, Boxing Day or New Year fall on a weekend. In Plan settings choose Queensland, Queensland and the Brisbane Ekka day, or None, and add shutdown periods such as a Christmas shutdown. Days not worked are shaded on the timeline, and a message says how far the finish moved. Plans made before holidays were added keep None until you change it, so their dates did not move.'],
  ['Lag and lead', 'On a waits-on link, a number of extra working days to wait after the step before ends, such as drying, delivery or approval time. A negative number is a lead: the step starts that many working days before the one it waits on ends. It is still finish-then-start. A lag is not copied to Tasks.'],
  ['Critical path and slack', 'Each step shows its slack: how many working days it can slip without moving the finish. Steps with none are marked Critical and outlined on the timeline; together they drive the finish date. When the plan is over, the line under the dates names them. A pinned step is held on its day, so the steps it waits on must end before it: if they cannot, their slack is negative.'],
  ['The timeline', 'Above the steps, the timeline draws every step as a bar from its first to its last day, with an arrow for each waits-on link and a line for today. Choose Week, Month or Quarter. Click a bar to jump to its step. Drag a bar to move that step to another day (it is then pinned there), or drag its right edge to change its length. A group cannot be dragged: its dates come from its sub-steps.'],
  ['From a diagram', 'In Diagrams, the Make a plan button turns a diagram into a plan: each box a step, each arrow a waits-on, decisions taken as Yes. It asks for the dates and the days each step takes, and links the plan back to the diagram. An Estimate lengths with AI button can suggest the days for each step: it is one AI request that sees only the step names, and every number can be changed.'],
  ['From a note', 'In an open note, Make a plan (next to Convert to Task) turns the note\'s lists into a plan: headings become sections, each line of a list a step, and indented lines sub-steps. A length at the end of a line such as (3 days) or 2 weeks is used, a ticked check-box is a step that is already done, and a line starting Milestone: is a milestone. You choose whether numbered lists run in order and bullets together, everything one after another, or all together. The plan links back to the note.'],
  ['Clients', 'A plan can be filed under a CRM client and one of that client\'s projects, from the Client and Client project boxes at the top of the plan (or when it is made). Choosing a project also chooses its client. A plan made from a note starts with the note\'s client and project. The client\'s page and the client project\'s page each list their plans and can start a new one, the Plans list can be filtered to one client, and tasks sent from the plan are filed under the client and project. A client project\'s start and end dates follow its plans (the earliest start and latest finish): the dates you typed are kept and put back if you switch it off in the project\'s Brief or the plans go away.'],
  ['Send to Tasks', 'Plan steps are not Tasks until you send them, so they stay out of your task list, the weekly digest and the calendar. The checklist button on a step sends it to Tasks as a real task: its last day is the due date and its days are the estimate. Send all to Tasks does every step that is not there yet, and a group goes with its sub-steps as subtasks. It is a copy made at that moment: later changes to the plan are not copied to the task. The one thing that comes back is the status: when you tick, start or reopen the task in Tasks, its plan step gets the same status.'],
  ['On the calendar', 'In the Tasks calendar, the Plan steps button in its top bar shows the steps of your plans that are not in Tasks yet, each on the day it ends. They are read-only: click one to open its plan. A step you have sent to Tasks shows as the task itself, so nothing appears twice.'],
  ['Private', 'Your plans are yours alone. A deleted plan waits 30 days in the recycle bin in Settings, and an Undo button appears straight away. A deleted step shows an Undo button for about 10 seconds; after that it cannot be put back.'],
  ['Not included yet', 'A task in Tasks keeping its dates or name in step with its plan step (only the status comes back), sharing a plan, and a recycle bin for a single deleted step (it has a short Undo only).'],
];

// Everything the guide can point at: the two views plus the controls inside them.
export const GUIDE_TOOLS = [
  { id: 'menu', label: 'The menu and lists', tool: 'list' },
  { id: 'list', label: 'Your plans', tool: 'list' },
  { id: 'draft-ai', label: 'Draft with AI', tool: 'list' },
  { id: 'draft-brief', label: 'The brief and its files', tool: 'list' },
  { id: 'draft-questions', label: 'The AI\'s questions', tool: 'list' },
  { id: 'draft-review', label: 'Review the drafted steps', tool: 'list' },
  { id: 'estimates', label: 'Estimated lengths', tool: 'editor' },
  { id: 'templates', label: 'Templates', tool: 'list' },
  { id: 'from-template', label: 'Start from a template', tool: 'list' },
  { id: 'new', label: 'New plan', tool: 'list' },
  { id: 'search', label: 'Search', tool: 'list' },
  { id: 'delete', label: 'Delete and undo', tool: 'list' },
  { id: 'from-diagram', label: 'Make a plan from a diagram', tool: 'list' },
  { id: 'from-note', label: 'Make a plan from a note', tool: 'list' },
  { id: 'editor', label: 'One plan', tool: 'editor' },
  { id: 'dates', label: 'Start, finish by and working week', tool: 'editor' },
  { id: 'client', label: 'Client and client project', tool: 'editor' },
  { id: 'fit', label: 'Does it fit?', tool: 'editor' },
  { id: 'checks', label: 'Things to check', tool: 'editor' },
  { id: 'steps', label: 'Add and edit steps', tool: 'editor' },
  { id: 'reorder', label: 'Reorder and regroup steps', tool: 'editor' },
  { id: 'save-template', label: 'Save as template', tool: 'editor' },
  { id: 'split', label: 'Split a step', tool: 'editor' },
  { id: 'join', label: 'Join steps', tool: 'editor' },
  { id: 'length', label: 'Days a step takes', tool: 'editor' },
  { id: 'holidays', label: 'Public holidays and shutdowns', tool: 'editor' },
  { id: 'waits-on', label: 'Waits on', tool: 'editor' },
  { id: 'critical', label: 'Critical path and slack', tool: 'editor' },
  { id: 'lag', label: 'Lag and lead on a link', tool: 'editor' },
  { id: 'pin', label: 'Pin a step to a day', tool: 'editor' },
  { id: 'groups', label: 'Groups and sub-steps', tool: 'editor' },
  { id: 'milestones', label: 'Milestones', tool: 'editor' },
  { id: 'status', label: 'Status', tool: 'editor' },
  { id: 'timeline', label: 'The timeline', tool: 'editor' },
  { id: 'tasks', label: 'Send to Tasks', tool: 'editor' },
  { id: 'calendar', label: 'Plan steps on the calendar', tool: 'editor' },
  { id: 'delete-step', label: 'Delete a step', tool: 'editor' },
];
