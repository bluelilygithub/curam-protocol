import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../utils/apiClient';
import Tooltip from './Tooltip';

// The "is my PC connected?" light for any app that uses PC Link (docs/pc-link.md). Admin-only, like PC Link itself.
//   <PcLinkStatus tools={['skills.list', 'skills.write']} onChange={setPc} />
// onChange gets { setUp, online, allowed, missing } so the app can enable or explain its PC buttons. Rechecks every 20 s.

const COLOR = { ok: '#16a34a', off: '#f59e0b', none: '#ef4444' };

export function usePcLink(tools = [], everyMs = 20000) {
  const [state, setState] = useState(null);
  const key = tools.join(',');
  const load = useCallback(async () => {
    try {
      const res = await api.get('/api/pc-link/status');
      const d = await res.json();
      const have = d.device?.tools || [];
      const missing = key ? key.split(',').filter((t) => !have.includes(t)) : [];
      setState({ setUp: !!d.device, online: !!d.device?.online, allowed: missing.length === 0, missing, hostname: d.device?.hostname, waiting: d.waiting });
    } catch { setState({ setUp: false, online: false, allowed: false, missing: [], error: true }); }
  }, [key]);
  useEffect(() => { load(); const t = setInterval(load, everyMs); return () => clearInterval(t); }, [load, everyMs]);
  return [state, load];
}

export default function PcLinkStatus({ tools = [], onChange }) {
  const [s] = usePcLink(tools);
  useEffect(() => { if (s && onChange) onChange(s); }, [s, onChange]);
  if (!s) return null;
  const [tone, label, tip] = !s.setUp
    ? ['none', 'PC not set up', 'PC Link is not set up. Click to connect your PC to Vault.']
    : !s.allowed
      ? ['off', 'PC needs permission', `Your PC does not allow: ${s.missing.join(', ')}. Click to see how to allow them or update the program.`]
      : s.online
        ? ['ok', `PC connected${s.hostname ? ` (${s.hostname})` : ''}`, 'Your PC is connected through PC Link. Click for details.']
        : ['off', 'PC offline', 'Your PC is not connected right now (off, asleep or logged out). Changes wait and go through when it is back. Click for details.'];
  return (
    <Tooltip text={tip}>
      <Link to="/pc-link" className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-full border hover:opacity-70 transition-opacity duration-200"
        style={{ borderColor: COLOR[tone], color: 'var(--color-text)' }}>
        <span aria-hidden="true" className="inline-block w-2 h-2 rounded-full" style={{ background: COLOR[tone] }} />
        {label}
      </Link>
    </Tooltip>
  );
}
