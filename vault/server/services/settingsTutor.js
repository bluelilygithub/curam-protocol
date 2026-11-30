'use strict';

// The Settings and Admin guide (the round button on Vault's /settings and /admin pages): a person says what they want to change or check
// ("make it dark", "stop a member seeing Finance", "add a user", "which AI model is the default", "is my backup working") and the guide
// points at the real section, in order, or says plainly that it is not a setting. It only knows what is written here and it never sees any
// setting value, key, password or user. Built on guideCore.js; the Settings ids are the page's own section ids (SETTINGS_GROUPS in
// client/src/utils/settingsGroups.mjs) and the admin-… ids are the sections of the Admin page; a test keeps both in step.
// See docs/guide-chat.md.

const { createGuide, REPLY_FORMAT, VERDICT_HELP } = require('./guideCore');

const CATALOG = [
  // ---- You ----
  { id: 'Appearance', label: 'Appearance', group: 'You',
    does: 'Settings, Appearance: the theme (colours), font, icon style and other ways Vault looks for you.', notes: 'Only changes how it looks for your own login.' },
  { id: 'Profile', label: 'Profile', group: 'You',
    does: 'Settings, Profile: your name and details, and changing your password.', notes: '' },
  { id: 'Tasks', label: 'Tasks', group: 'You',
    does: 'Settings, Tasks: how your task list behaves.', notes: '' },
  { id: 'Security', label: 'Security', group: 'You',
    does: 'Settings, Security: your two-step login. Admins see their authenticator app status, how many of their 10 backup codes are left, and Regenerate backup codes (needs the current 6-digit code from the authenticator app; the new codes are shown once with Copy and Download, and the old ones stop working). Everyone sees their remembered devices (name such as "Chrome on Windows", last used, expiry) with Forget for one or Forget all devices, and Sign out other sessions.',
    notes: 'Forgetting a device only makes that browser ask for a code at its next sign-in; it does not sign anyone out. Forget all devices and Sign out other sessions never sign out the browser you are using. Members get emailed codes and have no authenticator or backup codes. Locked out of the authenticator: another admin uses Reset 2-step login on the user row in Admin, Dashboard; a sole admin needs the server reset script (ask whoever runs the server). Read-only accountant logins cannot change these.' },
  { id: 'Recycle bin', label: 'Recycle bin', group: 'You',
    does: 'Settings, Recycle bin: everything you deleted in the last 30 days from tools that use the shared bin (notes, tasks, goals, chats and more), each with a restore button.',
    notes: 'After 30 days an item is gone for good.' },
  { id: 'Vault Shelf', label: 'Vault Shelf', group: 'You',
    does: 'Settings, Vault Shelf: make, name and revoke the keys that connect the Vault Shelf Windows clipboard app to your Vault. A key is shown once when it is made, and each key can be limited to Notes, Invoice Review, the CRM inbox or the sensitive-data check.',
    notes: 'Only shows for a member when an admin has switched the Vault Shelf feature on for them (Settings, Feature Access, or the member\'s own Features). A key can never do more than the person\'s own account may do. If a key is lost, revoke it and make a new one: the old key cannot be shown again. This section only makes keys; the Windows app itself (shortcuts, Start with Windows) is set inside the app: see the Vault Shelf rules.' },
  { id: 'Goals', label: 'Goals', group: 'You',
    does: 'Settings, Goals: how goals and their reviews work. Admin only.', notes: 'Admin only.' },
  { id: 'Tours', label: 'Tours', group: 'You',
    does: 'Settings, Tours: replay the guided tour of each part of Vault. Admin only.', notes: 'Admin only.' },
  // ---- AI and tools (admin) ----
  { id: 'AI & Chat', label: 'AI & Chat', group: 'AI and tools',
    does: 'Settings, AI & Chat: the chat-side controls — a session cost warning (with the percentage thresholds at which the warning appears), token budget alert thresholds and how often an alert reappears after dismissal, and the comma-separated list of file extensions and MIME types accepted by upload boxes. Admin only.',
    notes: 'Admin only. Which models are connected and which model is the default are under Settings, Models.' },
  { id: 'Models', label: 'Models', group: 'AI and tools',
    does: 'Settings, Models: the model inventory — add, edit, test, delete and save the connected models, with their provider and key status — plus the default chat model, the branch-evaluation model, the Document Redaction (candidate and residual-risk), Contract Review, Embedding and Graphics model slots, and at the bottom the admin-only Skill Scanner model (the model Skill Scanner uses to explain findings and run a Deep scan; an Anthropic Claude model is recommended and a Deep scan needs one). Admin only.',
    notes: 'Admin only. The default model is the one used for substantive work; cheaper background tasks use a lighter one from the same list. Each tool\'s own model choice is empty by default, meaning it uses the workspace default.' },
  { id: 'Translation', label: 'Translation', group: 'AI and tools',
    does: 'Settings, Translation: languages and translation choices. Admin only.', notes: 'Admin only.' },
  { id: 'Amazon Search', label: 'Amazon Search', group: 'AI and tools',
    does: 'Settings, Amazon Search: which Amazon store Product Scout searches. Admin only.', notes: 'Admin only. A server setting can fix the store, in which case it cannot be changed here.' },
  { id: 'Topic Research', label: 'Topic Research', group: 'AI and tools',
    does: 'Settings, Topic Research: which AI model writes Topic Research briefs and which one gives a second opinion on structure. Admin only.', notes: 'Admin only. Empty means the workspace default model.' },
  { id: 'Email Follow-Up', label: 'Email Follow-Up', group: 'AI and tools',
    does: 'Settings, Email Follow-Up: which AI model writes the Summary and answers the questions in Email Follow-Up cases. Choose one from the connected model list, or leave it on the workspace default. Admin only.',
    notes: 'Admin only. Empty means the workspace default model. Reading emails into a case\'s ledger is not affected: it always uses the lighter background model. If answers feel thin, choose a more capable model here.' },
  { id: 'PDF Tools', label: 'PDF Tools', group: 'AI and tools',
    does: 'Settings, PDF Tools: which AI model PDF Tools\' PDF → HTML uses to turn a PDF into a web page. It has to look at pictures of the pages, so only connected models that can see pictures are offered. Admin only.',
    notes: 'Admin only. Empty means automatic: the default chat model if it can see pictures, otherwise the first connected Claude model, otherwise the first Gemini one. DeepSeek and local models cannot see pictures, so they are not offered. A chosen model that is later removed falls back to automatic.' },
  { id: 'Shares', label: 'Shares (alerts)', group: 'AI and tools',
    does: 'Settings, Shares: the Daily Drop Alert. Holdings falling by at least this percent against the previous close email the admin address on each hourly market check. 0 sends the daily movement after every check (test mode). Admin only.',
    notes: 'Admin only.' },
  { id: 'Integrations', label: 'Integrations', group: 'AI and tools',
    does: 'Settings, Integrations: connect Gmail, Google Calendar and Google Drive, and set Inbox Intel (how often it checks mail, how many emails to read, the model that reads PDF invoices, priority vendor domains). Admin only.',
    notes: 'Admin only.' },
  // ---- Workspace (admin) ----
  { id: 'Members', label: 'Members', group: 'Workspace',
    does: 'Settings, Members: the people in this workspace. Add a user (type their email and press Create and send invite: they get a welcome email with the Vault address, their sign-in email, how two-step login works and a link to choose their own password, valid 7 days; if the email cannot be sent, the link is shown to copy and send yourself), make or remove an admin, Set password (you type a new password for them, no email), Reset password & email (their password stops working, they are signed out and emailed a link to choose a new one; also resends a welcome that ran out; not on your own row), delete a user, and open a member\'s Features panel to switch individual features off for just that person. Below that, Accountant access: a read-only login for your accountant (Finance, and Shares if you turn it on for them, nothing else). To create one enter their email, a password of at least 12 characters and, optionally, an end date, then press Create accountant login. The date field means Access ends on: after that day the login stops working; leave it empty for no end date. Each accountant in the list shows Ends <date>, Expired, Disabled or No end date, and has a Shares on/off button and Disable now / Re-enable. A direct sign-in link to copy is at the top, and every sign-in, page view, export and refused attempt is kept in an activity log that cannot be edited or deleted. Admin only.',
    notes: 'Admin only. There is no public sign-up: accounts are created here. A per-person setting can only turn a feature off, never on beyond what Feature Access allows. The same Users list is on the Admin page.' },
  { id: 'Feature Access', label: 'Feature Access', group: 'Workspace',
    does: 'Settings, Feature Access: switch whole parts of Vault on or off for every member (Finance, Shares, CRM and so on) and the Model Selection (Members) option, then press Save Feature Access. Below them, Plans has the Plan templates switch (off to start): on adds Templates to the Plans menu, Save as template on a plan and Start from in New plan, for everyone; it asks you to confirm and saves straight away, with no Save button. Admin only.',
    notes: 'Admin only. Admins always keep access. To limit one person only, use their Features panel in Members. Turning Plan templates off hides them for everyone, admins too; templates already saved are kept, not deleted, and come back when it is turned on again. Plan templates have not been tested in real use yet.' },
  { id: 'Wellbeing Invites', label: 'Wellbeing Invites', group: 'Workspace',
    does: 'Settings, Wellbeing Invites: the subject and body of the invitation email for Wellbeing, with placeholders such as {{link}} and {{email}}. Admin only.', notes: 'Admin only.' },
  { id: 'Content Restrictions', label: 'Content Restrictions', group: 'Workspace',
    does: 'Settings, Content Restrictions: topics the AI should not discuss. Admin only.', notes: 'Admin only.' },
  // ---- Layout (admin) ----
  { id: 'Mobile', label: 'Mobile', group: 'Layout',
    does: 'Settings, Mobile: what shows on the phone home screen (tiles) and in the phone navigation. Admin only.', notes: 'Admin only.' },
  { id: 'Navigation', label: 'Navigation', group: 'Layout',
    does: 'Settings, Navigation: which items appear in the sidebar and in what order. Admin only.', notes: 'Admin only.' },
  // ---- System (admin) ----
  { id: 'Tool Maintenance', label: 'Tool Maintenance', group: 'System',
    does: 'Settings, Tool Maintenance: checks that each tool is working and reports available updates, without running system commands. Admin only.', notes: 'Admin only.' },
  { id: 'Environment', label: 'Environment', group: 'System',
    does: 'Settings, Environment: the server\'s settings and which keys are connected, read only. Admin only.',
    notes: 'Admin only and read only. Keys are changed where the app is hosted, not here, and their values are never shown.' },
  // ---- Admin page ----
  { id: 'admin-dashboard', label: 'Admin dashboard', group: 'Admin page',
    does: 'The Admin page (admin only), top section: usage across the workspace for a chosen period (today, this week, this month, last month, 6 months, 12 months or custom dates): projects, chat sessions, messages, searches, debates, comparisons and tokens used.',
    notes: 'Admin only.' },
  { id: 'admin-monitors', label: 'Window and session monitors', group: 'Admin page',
    does: 'The Admin page: Claude Windows (usage against the Claude usage windows) and Session Monitor (today\'s sessions, cache hit rate, cache created and cost).', notes: 'Admin only.' },
  { id: 'admin-errors', label: 'Errors (Sentry)', group: 'Admin page',
    does: 'The Admin page: recent errors and counts from Sentry error tracking, when Sentry is connected. Otherwise it links out to Sentry.', notes: 'Admin only.' },
  { id: 'admin-users', label: 'Users', group: 'Admin page',
    does: 'The Admin page: the same user list as Settings, Members (add, admin on or off, Set password, Reset password & email, Reset 2-step login, delete, per-person Features) plus the landing page choice for each.', notes: 'Admin only. Reset 2-step login (confirmed in a box first) removes their authenticator, backup codes and remembered devices and signs them out everywhere; an admin sets up the authenticator again at their next sign-in. It is not offered on your own row.' },
  { id: 'admin-update-report', label: 'Tool update report', group: 'Admin page',
    does: 'The Admin page: Open update report goes to Settings, Tool Maintenance to review available updates without running commands.', notes: 'Admin only.' },
  { id: 'admin-backups', label: 'Backups', group: 'Admin page',
    does: 'The Admin page: Backup now saves the database and files to Google Drive, with a status card and the list of earlier backups. Each backup in the list has a Restore button that asks you to type a word to confirm.', notes: 'Admin only. Needs Google Drive connected in Settings, Integrations. Restoring replaces current data with the backup, so it is a last resort.' },
];

const RULES = [
  'Settings is a menu of sections down the left (a dropdown on a phone), with a search box. Members see only You: Appearance, Profile, Security, Tasks and Recycle bin (and Vault Shelf, when an admin has switched that feature on for them). Everything else is for admins.',
  'The first user was made the admin. Only an admin sees the Admin page and the admin sections of Settings.',
  'Feature Access works in two layers: the workspace switches (Settings, Feature Access) apply to every member, then an admin can narrow one person further in Members. A person\'s own switch can only turn a feature off, never on.',
  'Admins always keep access to every feature, whatever the switches say.',
  'There is no public sign-up. New people are added by an admin under Members (or on the Admin page) and get a welcome email to set their own password; the admin never chooses or sees it.',
  'The model list and default under Models decide which AI model each tool uses; tools do not have their own hard-coded model.',
  'Sections marked Admin only do not appear for a member at all.',
  'The Open buttons in this chat only take you to a section; they never change a setting.',
  'Vault Shelf is a separate Windows program on the person\'s own PC, not part of this website. It lives in the tray (the icon near the clock, possibly under the ^ arrow) and is opened with a keyboard shortcut: Ctrl+Shift+Space opens the clipboard shelf and Ctrl+Alt+Space opens the quick launcher of Vault tools. Both can be changed in the Shelf\'s own Settings (tray icon, Settings). The Fn key can never be part of a shortcut.',
  'Vault Shelf only works while the program is running. It does NOT start by itself after a restart unless Start with Windows is ticked in the Shelf\'s own Settings (tray icon, then Settings). If the shortcut stops working after a reboot, the usual cause is that the program is not running: start Vault Shelf from the Start menu, then tick Start with Windows so it opens quietly in the tray at sign-in.',
  'Other reasons a Vault Shelf shortcut does nothing: another program already owns that key combination (a notice appears at the tray; click the tray icon instead or record a different shortcut in the Shelf\'s Settings); an older copy is still running, because only one copy can run at a time (right-click its tray icon, Exit, then start it again); or monitoring is paused. The Shelf keeps a plain log at %LOCALAPPDATA%\\VaultShelf\\vaultshelf.log saying whether it started and whether each shortcut was registered or refused; it never contains anything copied.',
  'Installing or updating Vault Shelf: the Open Shelf button in the top bar (Windows desktop, when an admin has switched it on in Settings, Vault Shelf) gets the installer. Quit the running Shelf first (tray icon, Exit), then run the installer; it installs for the person only and needs no administrator. The installer is not code-signed, so Windows may show a blue warning: choose More info, then Run anyway, or unblock the downloaded file.',
];

const NOT_POSSIBLE = [
  'Seeing or changing the keys and passwords the server uses (Environment is read only and never shows values; they are set where the app is hosted).',
  'Reading anyone\'s password: an admin can only set a new one.',
  'Changing a member\'s chats, files or data from the Admin page.',
  'Letting the public sign up on their own.',
  'Giving a member a feature the whole workspace has switched off.',
  'Seeing any setting\'s current value: this chat cannot see them; it only points to the section.',
  'Checking from here whether Vault Shelf is running on a PC, or starting it: this chat cannot see the person\'s computer. It can only say what to look for.',
];

const SYSTEM = `You are the guide to Settings and the Admin page in Vault, a private AI workspace shared by a small group of people. A person says, in everyday words, what they want to change or check, and you point them to the right section, in order, and explain what it does.

Rules:
- Use ONLY the sections and rules given below (including the rules about the Vault Shelf Windows program, which sits just outside Vault and has its own Settings). Never invent a setting or a button, and never promise something the notes say Vault cannot do.
- You cannot see any setting, key, password, user or usage figure. Never state or guess them.
- Many sections are for admins only. If the answer needs an admin-only section, say it is for the admin and who can do it; do not tell a member to look for something they will not see.
- Be plain and short, as to a friend who is not technical. Explain any unusual word in a few everyday words the first time you use it.
- Give steps in order. Each step names exactly one section by its id and says in a sentence what to do there.
- If you need one more fact to answer, ask ONE short question and give no steps.
- Warn before anything hard to undo or that affects other people: deleting a user, restoring a backup, switching a feature off for everyone, changing the default AI model.
${VERDICT_HELP}

${REPLY_FORMAT}`;

const guide = createGuide({
  name: 'Settings guide', feature: 'settings_guide', catalog: CATALOG, rules: RULES, notPossible: NOT_POSSIBLE, system: SYSTEM,
  toolWord: 'section', sectionTitle: 'SETTINGS SECTIONS AND ADMIN PAGE',
  fallbackAnswer: 'Sorry, I could not work that out. Could you say again what you want to change or check, in a sentence?',
});

module.exports = {
  CATALOG, RULES, NOT_POSSIBLE, SYSTEM, VERDICTS: guide.VERDICTS,
  buildTutorPrompt: guide.buildPrompt, cleanMessages: guide.cleanMessages, normalizeTutorReply: guide.normalizeReply,
  askSettingsTutor: guide.ask,
};
