import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../utils/apiClient';
import useToastStore from '../../store/toastStore';
import Tooltip from '../../components/Tooltip';
import { Btn, Sel, MUTED } from './ticketUi';

const money = (n) => Number(n || 0).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
const STATUS = { draft: 'Draft', sent: 'Sent', paid: 'Paid', void: 'Void', accepted: 'Accepted', declined: 'Declined' };
const financeHref = (inv) => `/finance?tab=${inv.docType === 'quote' ? 'Quotes' : 'Invoices'}&invoiceId=${inv.id}`;
const label = (inv) => `${inv.number} · ${STATUS[inv.status] || inv.status} · ${money(inv.total)}`;

/**
 * The ticket's invoices (docs/tickets.md "Invoices"): Make an invoice (opens Finance's own form, filled in from the ticket), link an existing
 * one, unlink, and open each in Finance. Status comes live from Finance. Hidden for people without Finance (the route answers 403).
 */
export default function TicketInvoices({ ticketId, panel, onLinked }) {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const [data, setData] = useState(null);
  const [pick, setPick] = useState('');

  const load = useCallback(async () => {
    const r = await api.get(`/api/tickets/${ticketId}/invoices`);
    if (r.ok) setData(await r.json());
  }, [ticketId]);
  useEffect(() => { load().catch(() => {}); }, [load]);
  // paid in Finance in another tab: show it when the person comes back
  useEffect(() => { const f = () => load().catch(() => {}); window.addEventListener('focus', f); return () => window.removeEventListener('focus', f); }, [load]);

  const link = async (invoiceId, linked) => {
    const r = await api.put(`/api/tickets/${ticketId}/invoices/${invoiceId}`, { linked });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return addToast(d.error || 'That could not be saved.', 'error');
    setData(d); setPick('');
    onLinked?.(); // the history gained a line
  };

  if (!data) return null;
  return (
    <section className="rounded-xl border p-4" style={panel}>
      <h2 className="text-sm font-semibold mb-2" style={{ color: 'var(--color-text)' }}>Invoices</h2>
      {data.invoices.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm mb-2">
          {data.invoices.map((inv) => (
            <li key={inv.id} className="group flex items-center justify-between gap-2">
              <span style={{ color: 'var(--color-text)' }}>
                {inv.number} <span className="text-xs" style={{ color: inv.status === 'paid' ? 'var(--color-primary)' : 'var(--color-muted)' }}>
                  {STATUS[inv.status] || inv.status}{inv.status === 'paid' && inv.paidAt ? ` ${inv.paidAt}` : ''}</span>
                <span className="text-xs" style={MUTED}> · {money(inv.total)}</span>
              </span>
              <span className="flex items-center gap-2 flex-shrink-0">
                <Link to={financeHref(inv)} className="text-xs hover:opacity-70" style={{ color: 'var(--color-primary)' }}>Open</Link>
                <Tooltip text="Unlink from this ticket. The invoice stays in Finance.">
                  <button type="button" className="text-xs opacity-0 group-hover:opacity-70 focus:opacity-70" style={MUTED} onClick={() => link(inv.id, false)} aria-label={`Unlink ${inv.number}`}>✕</button>
                </Tooltip>
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs mb-2" style={MUTED}>No invoices yet. Bill as the work goes: a ticket can have several.</p>}
      {data.others > 0 && <p className="text-xs mb-2" style={MUTED}>{data.others} more in someone else's Finance.</p>}
      <div className="flex flex-col gap-2">
        <Tooltip text="Opens a new invoice in your Finance, filled in from this ticket (client, title). Check the lines and price, then save. It links back here.">
          <Btn variant="secondary" onClick={() => navigate(`/finance?tab=Invoices&ticketId=${ticketId}`)}>Make an invoice</Btn>
        </Tooltip>
        {data.linkable.length > 0 && (
          <Tooltip text="Link an invoice or quote you already made in Finance.">
            <Sel value={pick} onChange={(v) => { setPick(v); if (v) link(v, true); }} label="Link an existing invoice">
              <option value="">Link an existing invoice…</option>
              {data.linkable.map((inv) => <option key={inv.id} value={inv.id}>{label(inv)}</option>)}
            </Sel>
          </Tooltip>
        )}
      </div>
    </section>
  );
}
