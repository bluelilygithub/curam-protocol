import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import api from '../utils/apiClient';
import useAuthStore from '../store/authStore';
import { useIcon } from '../providers/IconProvider';
import { DEFAULT_FEATURE_ACCESS } from '../utils/featureAccess';
import Tooltip from '../components/Tooltip';
import ToolSidebar from '../components/ToolSidebar';
import { JobStart } from '../components/JobStart';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import { VoiceInputProvider } from '../components/voiceInput/VoiceInput';
import PlanList from './plans/PlanList';
import NewPlanForm from './plans/NewPlanForm';
import DraftPage from './plans/DraftPage';
import useToastStore from '../store/toastStore';
import PlanEditor from './plans/PlanEditor';
import PlansTutorChat from './plans/PlansTutorChat';
import { startPlansTour, TOUR_KEY as PLANS_TOUR_KEY } from '../utils/tours/plansTour';
import { howItWorks, GUIDE_TOOLS, TEMPLATE_TOOL_IDS } from './plans/plansTools.mjs';
import { PLAN_GOALS } from './plans/planGoals.mjs';
import { PLAN_VIEWS, LAST_VIEW_KEY, viewOf, clientViews } from './plans/planLogic.mjs';

const OPEN_ON_LAST_KEY = 'vault_plans_open_on_last';
const read = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* storage blocked */ } };

/**
 * Plans (docs/plans.md), laid out like Tickets: the shared menu on the left (ToolSidebar) with New plan, the lists of plans and one list per
 * client, and "What do you want to do?" job tiles as the start screen. /plans?view=<id> is a list (planLogic PLAN_VIEWS, or client-<id>),
 * /plans?view=new the New plan form (?client= / ?clientProject= fill it in, with This is client work on), /plans/:id one plan.
 * Older links still work: /plans?client=ID opens that client's list, /plans?clientProject=ID all plans of that project.
 */
export default function PlansPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.isAdmin;
  const getIcon = useIcon();
  const navigate = useNavigate();
  const { id, draftId } = useParams();
  const addToast = useToastStore((s) => s.addToast);
  const [params, setParams] = useSearchParams();
  const info = useToolInfoModal('vault_plans_info_seen');

  const [featureAccess, setFeatureAccess] = useState({ ...DEFAULT_FEATURE_ACCESS });
  const [accessKnown, setAccessKnown] = useState(false);
  const canUse = isAdmin || featureAccess.plans !== false;
  useEffect(() => {
    api.get('/api/settings/feature-access')
      .then((r) => r.json())
      .then((d) => { if (d?.flags) setFeatureAccess({ ...DEFAULT_FEATURE_ACCESS, ...d.flags }); })
      .catch(() => {})
      .finally(() => setAccessKnown(true));
  }, []);

  // every plan, once, for the lists, the client part of the menu and the plans shown in the menu while one is open
  const [items, setItems] = useState(null);
  const [max, setMax] = useState(100);
  const [loadError, setLoadError] = useState('');
  const [templates, setTemplates] = useState(null);
  const [maxTemplates, setMaxTemplates] = useState(50);
  // the admin's Plan templates switch (Settings, Feature Access): off hides every template view, control and help line
  const [templatesOn, setTemplatesOn] = useState(false);
  const load = useCallback(async () => {
    try {
      const res = await api.get('/api/plans');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load your plans.');
      setItems(data.plans || []);
      if (data.max) setMax(data.max);
      setTemplatesOn(data.templatesEnabled === true);
      if (data.templatesEnabled === true) {
        const tres = await api.get('/api/plans?templates=1');
        const tdata = await tres.json().catch(() => ({}));
        if (tres.ok) { setTemplates(tdata.plans || []); if (tdata.max) setMaxTemplates(tdata.max); }
      } else setTemplates([]);
      setLoadError('');
    } catch (err) { setLoadError(err.message || 'Could not load your plans.'); setItems((prev) => prev || []); setTemplates((prev) => prev || []); }
  }, []);
  useEffect(() => { load(); }, [load, id]);

  // which screen: a list or the form named in the address; an old client link opens that client's list; otherwise the job tiles,
  // or the last list when "open on the tool I used last" is ticked
  const [openOnLast, setOpenOnLast] = useState(() => read(OPEN_ON_LAST_KEY) === '1');
  const asked = params.get('view');
  const projectFilter = params.get('clientProject') || '';
  const view = id || draftId ? null
    : ['start', 'new', ...(templatesOn ? ['new-template', 'templates'] : [])].includes(asked) ? asked
      : viewOf(asked, items || []) ? asked
        : params.get('client') ? `client-${params.get('client')}`
          : projectFilter ? 'all'
            : openOnLast ? (viewOf(read(LAST_VIEW_KEY), items || []) ? read(LAST_VIEW_KEY) : 'active') : 'start';
  useEffect(() => { if (view && viewOf(view, items || [])) write(LAST_VIEW_KEY, view); }, [view, items]);
  const lastList = viewOf(read(LAST_VIEW_KEY), items || []) || viewOf('active');

  // Settings -> Plans Tour opens /plans?tour=1 (the tour starts on All plans so the list is there to point at)
  // (it waits for the first load, which says whether templates are switched on)
  useEffect(() => {
    if (items && params.get('tour')) { setParams({ view: 'all' }, { replace: true }); setTimeout(() => startPlansTour(templatesOn), 400); }
  }, [items === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const showView = (v) => navigate(`/plans?view=${v}`);
  const onSelect = (toolId) => {
    if (toolId.startsWith('plan-')) navigate(`/plans/${toolId.slice(5)}`);
    else if (toolId === 'draft-ai') startDraft({});
    else showView(toolId);
  };
  // Draft with AI: a new draft (carrying what the New plan form already has), then its page
  const startDraft = async (setup = {}) => {
    try {
      const res = await api.post('/api/plans/drafts', setup);
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'A draft could not be started.');
      navigate(`/plans/draft/${out.draft.id}`);
    } catch (err) { addToast(err.message, 'error'); }
  };
  const pickJob = (goal) => (goal.draft ? startDraft({}) : goal.newPlan ? showView('new') : showView(goal.view));
  const TEMPLATES_VIEW = { id: 'templates', label: 'Templates', tip: 'Your saved plan shapes. Open one to change it, or use it to start a plan. Templates never appear in your lists of plans, the calendar or the attention list.', match: () => true };
  const toggleOpenOnLast = (on) => { setOpenOnLast(on); write(OPEN_ON_LAST_KEY, on ? '1' : '0'); };
  const startTour = () => {
    try { localStorage.removeItem(PLANS_TOUR_KEY); } catch (_) { /* ignore */ }
    if (id || view !== 'all') { navigate('/plans?view=all&tour=1'); setTimeout(() => startPlansTour(templatesOn), 500); return; }
    startPlansTour(templatesOn);
  };
  // the guide's Open buttons: a control on the list goes to a list; one inside a plan needs a plan open, so it stays put
  const openToolById = (toolId) => {
    const target = GUIDE_TOOLS.find((t) => t.id === toolId);
    if (!target || (!templatesOn && TEMPLATE_TOOL_IDS.includes(toolId))) return;
    if (toolId === 'new' || toolId === 'from-template') showView('new');
    else if (toolId === 'templates' || toolId === 'save-template') showView('templates');
    else if (target.tool === 'list' && (id || view === 'start' || view === 'new')) showView(lastList.id);
  };

  // the menu: New plan, the lists, one list per client, and (inside a plan) the plans in the list you came from
  const menu = useMemo(() => {
    const groups = [
      { label: 'Create', tip: templatesOn ? 'Start a new plan or a new template.' : 'Start a new plan.', tools: [
        { id: 'new', label: 'New plan', icon: 'plus', tip: `Opens the New plan form: a name, a start or finish date, the client if it is client work${templatesOn ? ', and (if you have any) a template to start from' : ''}.` },
        { id: 'draft-ai', label: 'Draft with AI', icon: 'sparkles', tip: 'Describe the work (and add files such as drawings): the AI asks a few questions, then drafts the steps for you to check, edit and keep. Nothing is added until you press Create plan.' },
        ...(templatesOn ? [{ id: 'new-template', label: 'New template', icon: 'copy', tip: 'Start an empty template: a plan shape you can reuse. The quicker way is Save as template on a plan you already have.' }] : []),
      ] },
      { label: 'Lists', tip: 'Your plans, by status. A plan moves between lists when you change its status in Plan settings.', tools: PLAN_VIEWS.map(({ id: vid, label, icon, tip }) => ({ id: vid, label, icon, tip })) },
    ];
    if (templatesOn) groups.push({ label: 'Templates', tip: 'Saved plan shapes you can start new plans from.', tools: [{ id: 'templates', label: `Templates${templates && templates.length ? ` (${templates.length})` : ''}`, icon: 'copy', tip: TEMPLATES_VIEW.tip }] });
    const clients = clientViews(items || []);
    if (clients.length) groups.push({ label: 'Clients', tip: 'One list per client that has plans.', tools: clients });
    if (id && items) {
      const inList = items.filter(lastList.match).slice(0, 30);
      if (inList.length) groups.push({ label: `In ${lastList.label}`, tip: `The plans in ${lastList.label}, so you can switch plans in one click.`, tools: inList.map((p) => ({ id: `plan-${p.id}`, label: p.title, icon: 'gantt-chart', tip: `Open "${p.title}".` })) });
    }
    return groups;
  }, [items, templates, templatesOn, id, lastList]); // eslint-disable-line react-hooks/exhaustive-deps

  if (accessKnown && !canUse) return <Navigate to="/" replace />;
  const current = id ? `plan-${id}` : draftId ? 'draft-ai' : view;

  return (
    <VoiceInputProvider lang="en-AU">
      <div className="flex flex-col sm:flex-row min-h-[calc(100dvh-3rem)]">
        <ToolSidebar title="Plans" icon="gantt-chart" groups={menu} current={current} onSelect={onSelect}
          onInfo={info.open} infoTip="How Plans work, and what they do not do yet." onTour={startTour} tourTip="Take the guided tour of Plans.">
          <Tooltip text="Go back to the job tiles: plan new work, carry on with a plan, see what is running late, look at a client's plans.">
            <button type="button" onClick={() => showView('start')}
              className="w-full flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition-opacity duration-200 hover:opacity-70"
              style={{ borderColor: view === 'start' ? 'var(--color-primary)' : 'var(--color-border)', color: view === 'start' ? 'var(--color-primary)' : 'var(--color-text)', background: 'var(--color-bg)' }}>
              {getIcon('layout-grid', { size: 13 })}
              What do you want to do?
            </button>
          </Tooltip>
        </ToolSidebar>

        <main className="flex-1 min-w-0 flex flex-col" style={{ background: 'var(--color-bg)' }}>
          {id && <PlanEditor key={id} id={Number(id)} backTo={lastList} onChanged={load} />}
          {draftId && <DraftPage key={draftId} draftId={Number(draftId)} templates={templates || []} />}
          {view === 'start' && (
            <div className="p-4 sm:p-6 max-w-5xl">
              <JobStart goals={PLAN_GOALS.filter((g) => templatesOn || !g.templates)} appName="Plans" tourId="plans-jobs" onPick={pickJob}
                intro="Plans works out when each step lands and whether it all finishes in time. Pick a job, choose a list on the left, or ask the guide (round button, bottom right)."
                labelFor={(toolId) => GUIDE_TOOLS.find((t) => t.id === toolId)?.label || toolId}
                openOnLast={openOnLast} onToggleOpenOnLast={toggleOpenOnLast} />
            </div>
          )}
          {view === 'new' && (
            <NewPlanForm key={`${params.toString()}|${templatesOn}`} full={(items || []).length >= max} max={max} templates={templates || []} onDraft={startDraft}
              templateId={templatesOn && params.get('template') ? Number(params.get('template')) : null}
              clientId={params.get('client') ? Number(params.get('client')) : null}
              clientProjectId={projectFilter ? Number(projectFilter) : null} />
          )}
          {view === 'new-template' && <NewPlanForm key="template" asTemplate full={(templates || []).length >= maxTemplates} max={maxTemplates} />}
          {view === 'templates' && (
            <PlanList view={TEMPLATES_VIEW} items={templates} error={loadError} onReload={load} asTemplates
              onNew={() => navigate('/plans?view=new-template')} onUse={(t) => navigate(`/plans?view=new&template=${t.id}`)} />
          )}
          {view && view !== 'start' && view !== 'new' && viewOf(view, items || []) && (
            <PlanList view={viewOf(view, items || [])} items={items} error={loadError} onReload={load} projectFilter={projectFilter}
              onNew={() => navigate(`/plans?view=new${params.get('client') ? `&client=${params.get('client')}` : view.startsWith('client-') ? `&client=${view.slice(7)}` : ''}${projectFilter ? `&clientProject=${projectFilter}` : ''}`)}
              clearProject={() => { const next = new URLSearchParams(params); next.delete('clientProject'); setParams(next); }} />
          )}
        </main>
      </div>

      {info.show && (
        <ToolInfoModal title="How Plans Work" onClose={info.close}>
          <p className="text-sm" style={{ color: 'var(--color-text)' }}>
            A plan is a list of steps, each with a length in working days. Say when it starts and Plans works out when every step lands, and whether it finishes by your end date. Your plans are saved to your account and nobody else can see them. Not sure where to start? Press the round guide button at the bottom right and say what you want to do.
          </p>
          <div className="rounded-lg p-3 text-sm space-y-2" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}>
            {howItWorks(templatesOn).map(([heading, text]) => (
              <p key={heading} style={{ color: 'var(--color-text)' }}><strong>{heading}</strong> — {text}</p>
            ))}
          </div>
        </ToolInfoModal>
      )}
      <PlansTutorChat currentTool={id ? 'editor' : draftId ? 'draft' : 'list'} onOpenTool={openToolById} />
    </VoiceInputProvider>
  );
}
