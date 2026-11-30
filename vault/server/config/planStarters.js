'use strict';

// Starter templates for Plans (docs/plans.md "Starter templates"). Nothing is added to anyone's account until they press Add starter
// templates on the Templates list and choose which to add; adding one twice does nothing the second time. Lengths are typical guesses
// and are marked as estimates on every step, to be changed to suit the job (the owner reviews the structural lengths).
//
// A step: { ref, title, days, group?: ref of the group it sits in, milestone?: true, waitsOn?: [[ref, lagDays], ...], notes? }.
// A group is a step with no days that others name as their group. `node server/config/planStarters.test.js` checks every link and group
// points at a real step, nothing loops, milestones have no days and other steps have 1 to 250.

const STARTERS = [
  {
    key: 'house-extension-qld',
    title: 'House extension (Qld)',
    description: 'A residential extension in Queensland: design, engineering, building approval through a private certifier, builder, and construction with the usual inspections.',
    holidays: 'qld',
    steps: [
      { ref: 'brief', title: 'Client brief and budget', days: 2 },
      { ref: 'survey', title: 'Site measure and survey', days: 3, waitsOn: [['brief', 0]] },
      { ref: 'design', title: 'Design' },
      { ref: 'concept', title: 'Concept design', days: 10, group: 'design', waitsOn: [['survey', 0]] },
      { ref: 'concept-ok', title: 'Client approves concept', milestone: true, group: 'design', waitsOn: [['concept', 3]], notes: 'Allow a few days for the client to review.' },
      { ref: 'drawings', title: 'Working drawings', days: 10, group: 'design', waitsOn: [['concept-ok', 0]] },
      { ref: 'engineering', title: 'Structural engineering', days: 10, waitsOn: [['concept-ok', 0]], notes: 'Engineer\'s design and Form 15 design certificate.' },
      { ref: 'approval', title: 'Building approval' },
      { ref: 'lodge', title: 'Lodge with the building certifier', days: 2, group: 'approval', waitsOn: [['drawings', 0], ['engineering', 0]] },
      { ref: 'approved', title: 'Building approval issued', milestone: true, group: 'approval', waitsOn: [['lodge', 15]], notes: 'The lag is the certifier\'s assessment time; change it to what your certifier quotes.' },
      { ref: 'quotes', title: 'Builder quotes', days: 15, waitsOn: [['drawings', 0]] },
      { ref: 'contract', title: 'Building contract signed', milestone: true, waitsOn: [['quotes', 0], ['approved', 0]] },
      { ref: 'build', title: 'Construction' },
      { ref: 'establish', title: 'Site establishment', days: 3, group: 'build', waitsOn: [['contract', 10]] },
      { ref: 'footings', title: 'Footings and slab', days: 10, group: 'build', waitsOn: [['establish', 0]] },
      { ref: 'footings-ok', title: 'Footings inspection', milestone: true, group: 'build', waitsOn: [['footings', 0]] },
      { ref: 'frame', title: 'Frame', days: 15, group: 'build', waitsOn: [['footings-ok', 0]] },
      { ref: 'frame-ok', title: 'Frame inspection', milestone: true, group: 'build', waitsOn: [['frame', 0]] },
      { ref: 'lockup', title: 'Roof and lock-up', days: 15, group: 'build', waitsOn: [['frame-ok', 0]] },
      { ref: 'fitout', title: 'Fit-out and finishes', days: 25, group: 'build', waitsOn: [['lockup', 0]] },
      { ref: 'final-ok', title: 'Final inspection', milestone: true, group: 'build', waitsOn: [['fitout', 0]] },
      { ref: 'handover', title: 'Handover', milestone: true, waitsOn: [['final-ok', 0]] },
    ],
  },
  {
    key: 'structural-engineering-job',
    title: 'Structural engineering job',
    description: 'A structural engineering commission from enquiry to Form 16: proposal, site inspection, calculations, drawings, Form 15 design certificate, construction-stage inspections and invoice.',
    holidays: 'qld',
    steps: [
      { ref: 'enquiry', title: 'Enquiry and brief', days: 1 },
      { ref: 'proposal', title: 'Fee proposal', days: 2, waitsOn: [['enquiry', 0]] },
      { ref: 'accepted', title: 'Client accepts proposal', milestone: true, waitsOn: [['proposal', 3]], notes: 'The lag allows for the client to reply.' },
      { ref: 'inspect', title: 'Site inspection', days: 1, waitsOn: [['accepted', 0]] },
      { ref: 'existing', title: 'Review existing drawings and reports', days: 2, waitsOn: [['accepted', 0]] },
      { ref: 'design', title: 'Design' },
      { ref: 'calcs', title: 'Design calculations', days: 5, group: 'design', waitsOn: [['inspect', 0], ['existing', 0]] },
      { ref: 'drawings', title: 'Structural drawings', days: 5, group: 'design', waitsOn: [['calcs', 0]] },
      { ref: 'check', title: 'Independent check', days: 1, group: 'design', waitsOn: [['drawings', 0]] },
      { ref: 'form15', title: 'Form 15 design certificate', milestone: true, waitsOn: [['check', 0]] },
      { ref: 'issue', title: 'Issue to certifier and client', days: 1, waitsOn: [['form15', 0]] },
      { ref: 'construction', title: 'Construction stage' },
      { ref: 'footing-insp', title: 'Footing and pier inspection', days: 1, group: 'construction', waitsOn: [['issue', 20]], notes: 'The lag is the builder getting to footings; set it from the builder\'s programme.' },
      { ref: 'frame-insp', title: 'Frame and steel inspection', days: 1, group: 'construction', waitsOn: [['footing-insp', 15]] },
      { ref: 'form16', title: 'Form 16 inspection certificate', days: 1, waitsOn: [['frame-insp', 0]] },
      { ref: 'invoice', title: 'Final invoice', days: 1, waitsOn: [['form16', 0]] },
    ],
  },
  {
    key: 'website-build',
    title: 'Website build',
    description: 'A small business website: discovery, sitemap, design and sign-off, build, content, testing, launch and training.',
    holidays: 'qld',
    steps: [
      { ref: 'discovery', title: 'Discovery workshop', days: 2 },
      { ref: 'sitemap', title: 'Sitemap and content plan', days: 3, waitsOn: [['discovery', 0]] },
      { ref: 'wireframes', title: 'Wireframes', days: 5, waitsOn: [['sitemap', 0]] },
      { ref: 'design', title: 'Visual design', days: 8, waitsOn: [['wireframes', 0]] },
      { ref: 'signoff', title: 'Client signs off the design', milestone: true, waitsOn: [['design', 3]], notes: 'The lag allows for the client to review.' },
      { ref: 'build', title: 'Build' },
      { ref: 'theme', title: 'Build the pages', days: 15, group: 'build', waitsOn: [['signoff', 0]] },
      { ref: 'content', title: 'Load the content', days: 5, group: 'build', waitsOn: [['signoff', 0]] },
      { ref: 'forms', title: 'Forms and integrations', days: 3, group: 'build', waitsOn: [['theme', 0]] },
      { ref: 'testing', title: 'Testing on phones and browsers', days: 4, waitsOn: [['forms', 0], ['content', 0]] },
      { ref: 'review', title: 'Client review and fixes', days: 5, waitsOn: [['testing', 0]] },
      { ref: 'launch', title: 'Launch', milestone: true, waitsOn: [['review', 0]] },
      { ref: 'training', title: 'Training', days: 1, waitsOn: [['launch', 0]] },
      { ref: 'check', title: 'Post-launch check', days: 1, waitsOn: [['launch', 5]] },
    ],
  },
  {
    key: 'small-client-project',
    title: 'Small client project',
    description: 'A short piece of client work in two stages: kickoff, proposal, contract, delivery with a client review between stages, handover and invoice.',
    holidays: 'qld',
    steps: [
      { ref: 'kickoff', title: 'Kickoff call', days: 1 },
      { ref: 'proposal', title: 'Proposal', days: 2, waitsOn: [['kickoff', 0]] },
      { ref: 'contract', title: 'Contract signed', milestone: true, waitsOn: [['proposal', 3]] },
      { ref: 'stage1', title: 'Stage 1 delivery', days: 10, waitsOn: [['contract', 0]] },
      { ref: 'review1', title: 'Client reviews stage 1', milestone: true, waitsOn: [['stage1', 3]] },
      { ref: 'stage2', title: 'Stage 2 delivery', days: 10, waitsOn: [['review1', 0]] },
      { ref: 'final', title: 'Final review and changes', days: 2, waitsOn: [['stage2', 0]] },
      { ref: 'handover', title: 'Handover', milestone: true, waitsOn: [['final', 0]] },
      { ref: 'invoice', title: 'Invoice', days: 1, waitsOn: [['handover', 0]] },
    ],
  },
];

module.exports = { STARTERS };
