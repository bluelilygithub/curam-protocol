import React, { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import useAuthStore from '../store/authStore';
import useToastStore from '../store/toastStore';
import api from '../utils/apiClient';
import { useIcon } from '../providers/IconProvider';
import Tooltip from '../components/Tooltip';
import StoneTutorChat from './stone/StoneTutorChat';
import { GUIDE_TOOLS } from './stone/stoneTools.mjs';

// Admin page that frames the public Stone Visualiser (/stone-visualiser/, no sign-in, no AI) and adds the guide chat. The guide's Open
// button asks the frame to scroll to a panel section. The frame's envelope asks this page to email the design PDF to the signed-in person.
// The tour and the (i) box live in the visualiser itself, so they work on the public page too. docs/stone-visualiser.md.
export default function StoneVisualiserPage() {
  const isAdmin = !!useAuthStore((s) => s.user?.isAdmin);
  const toast = useToastStore((s) => s.show);
  const getIcon = useIcon();
  const frame = useRef(null);
  const [current, setCurrent] = useState('slab');
  const [openGuide, setOpenGuide] = useState(0);

  useEffect(() => {
    const onMsg = async (e) => {
      if (e.origin !== window.location.origin || !e.data) return;
      const w = frame.current?.contentWindow;
      if (e.data.type === 'sv-ready') w?.postMessage({ type: 'sv-enabled' }, window.location.origin); // turn the envelope on
      if (e.data.type === 'sv-open-guide') setOpenGuide((n) => n + 1); // the visualiser's chat icon opens the guide
      if (e.data.type === 'sv-email') {
        try {
          const res = await api.post('/api/stone/email-pdf', { pdf: e.data.pdf, title: e.data.title, link: e.data.link });
          w?.postMessage({ type: 'sv-email-result', ok: true }, window.location.origin);
          toast(`Emailed to ${res.sentTo}.`);
        } catch (err) {
          w?.postMessage({ type: 'sv-email-result', ok: false }, window.location.origin);
          toast(err.message || 'The email could not be sent.');
        }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [toast]);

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
        <h1 className="text-xl font-semibold flex items-center gap-2" style={{ color: 'var(--color-text)' }}>
          Stone Visualiser
        </h1>
        <Tooltip text="Open the public page in a new tab: the one clients see, with no guide and no sign-in.">
          <a href="/stone-visualiser/" target="_blank" rel="noopener noreferrer" className={`text-sm flex items-center gap-1 ${iconBtn}`} style={{ color: 'var(--color-primary)' }}>
            {getIcon('external-link', { size: 14 })} Public page
          </a>
        </Tooltip>
      </div>

      <iframe ref={frame} src="/stone-visualiser/" title="Stone Visualiser" allow="clipboard-write"
        className="w-full flex-1 rounded-lg" style={{ minHeight: 640, border: '1px solid var(--color-border)', background: '#fff' }} />

      <StoneTutorChat currentTool={current} onOpenTool={openGuideTarget} openSignal={openGuide} />
    </div>
  );
}
