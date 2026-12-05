import React, { useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import useAuthStore from '../store/authStore';
import { useIcon } from '../providers/IconProvider';
import Tooltip from '../components/Tooltip';
import ToolInfoModal, { useToolInfoModal } from '../components/ToolInfoModal';
import { startStoneTour } from '../utils/tours/stoneTour';
import StoneTutorChat from './stone/StoneTutorChat';
import { GUIDE_TOOLS, HOW_IT_WORKS } from './stone/stoneTools.mjs';

// Admin page that frames the public Stone Visualiser (/stone-visualiser/, no sign-in, no AI) and adds Vault's help around it: the (i)
// box, a compass tour and the guide chat. The guide's Open button asks the frame to scroll to a panel section. docs/stone-visualiser.md.
export default function StoneVisualiserPage() {
  const isAdmin = !!useAuthStore((s) => s.user?.isAdmin);
  const getIcon = useIcon();
  const info = useToolInfoModal('vault_stone_info_seen');
  const frame = useRef(null);
  const [current, setCurrent] = useState('slab');

  if (!isAdmin) return <Navigate to="/" replace />;

  const openGuideTarget = (id) => {
    const t = GUIDE_TOOLS.find((g) => g.id === id);
    if (!t) return;
    setCurrent(t.tool);
    frame.current?.contentWindow?.postMessage({ type: 'sv-guide', id }, window.location.origin);
  };
  const iconBtn = 'hover:opacity-70 transition-opacity duration-200';

  return (
    <div className="p-4 sm:p-6 max-w-[1700px] mx-auto flex flex-col" style={{ height: '100%' }}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h1 className="text-xl font-semibold flex items-center gap-2" style={{ color: 'var(--color-text)' }} data-tour="sv-help">
          Stone Visualiser
          <Tooltip text="What the Stone Visualiser shows and how to use it.">
            <button type="button" onClick={info.open} aria-label="How the Stone Visualiser works" className={iconBtn} style={{ color: 'var(--color-muted)', lineHeight: 1 }}>
              {getIcon('info', { size: 14 })}
            </button>
          </Tooltip>
          <Tooltip text="A short guided tour of the page.">
            <button type="button" onClick={startStoneTour} aria-label="Start the Stone Visualiser tour" className={iconBtn} style={{ color: 'var(--color-muted)', lineHeight: 1 }}>
              {getIcon('compass', { size: 14 })}
            </button>
          </Tooltip>
        </h1>
        <Tooltip text="Open the public page in a new tab: the one clients see, with no guide and no sign-in.">
          <a href="/stone-visualiser/" target="_blank" rel="noopener noreferrer" className={`text-sm flex items-center gap-1 ${iconBtn}`} style={{ color: 'var(--color-primary)' }}>
            {getIcon('external-link', { size: 14 })} Public page
          </a>
        </Tooltip>
      </div>

      <iframe ref={frame} src="/stone-visualiser/" title="Stone Visualiser" data-tour="sv-frame" allow="clipboard-write"
        className="w-full flex-1 rounded-lg" style={{ minHeight: 640, border: '1px solid var(--color-border)', background: '#fff' }} />

      {info.show && (
        <ToolInfoModal title="How the Stone Visualiser Works" onClose={info.close}>
          <div className="rounded-lg p-3 text-sm space-y-2" style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)' }}>
            {HOW_IT_WORKS.map(([head, text]) => <p key={head} style={{ color: 'var(--color-text)' }}><strong>{head}.</strong> {text}</p>)}
          </div>
        </ToolInfoModal>
      )}

      <StoneTutorChat currentTool={current} onOpenTool={openGuideTarget} />
    </div>
  );
}
