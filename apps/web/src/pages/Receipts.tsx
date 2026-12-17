import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PAYMENT_METHODS, RECEIPT_CATEGORIES, type Project, type Receipt } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { ReceiptButton } from '../components/Capture';
import { PendingThumb } from '../components/Pending';
import { centsToInput, Empty, Field, fmtBytes, fmtYmd, Icon, Modal, money, parseMoney, today } from '../components/ui';
import { useApp, useCached, useQueue } from '../state';

/** First and last day of a "YYYY-MM" month. */
const monthRange = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(y!, mo!, 0).getDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}` };
};
const thisMonth = () => today().slice(0, 7);

export function Receipts() {
  const { can } = useApp();
  return (
    <>
      <div className="tools"><h1 className="h1 grow">Receipts</h1></div>
      {!can('receipt.view.any') && <div className="mute">Receipts you have captured. The office reviews them.</div>}
      <ReceiptsList />
    </>
  );
}

export function ReceiptsList({ fixedProject }: { fixedProject?: Project }) {
  const { can, offline } = useApp();
  const reviewer = can('receipt.review');
  const [status, setStatus] = useState<'needs_review' | 'reviewed' | 'all'>(reviewer && !fixedProject ? 'needs_review' : 'all');
  const [projectId, setProjectId] = useState(fixedProject?.id ?? '');
  const [month, setMonth] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Receipt | null>(null);
  const projects = useCached('projects:current:', () => api.projects('current'), []).data?.projects ?? [];
  const filters = useMemo(() => ({ status, projectId, q, ...(month ? monthRange(month) : {}) }), [status, projectId, q, month]);
  const list = useCached(`receipts:${JSON.stringify(filters)}`, () => api.receipts(filters), [JSON.stringify(filters)]);
  const receipts = list.data?.receipts ?? [];
  const queueState = useQueue();
  const pending = queueState.items.filter((i) => i.kind === 'receipt' && (!fixedProject || i.projectId === fixedProject.id));
  const total = receipts.reduce((s, r) => s + (r.amountCents ?? 0), 0);
  const missing = receipts.filter((r) => r.amountCents == null).length;

  // Refresh when queued receipts finish uploading.
  const [lastPending, setLastPending] = useState(pending.length);
  useEffect(() => { if (pending.length < lastPending) void list.reload(); setLastPending(pending.length); }, [pending.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const printHref = `/print/receipts?${new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][])}`;
  const idx = open ? receipts.findIndex((r) => r.id === open.id) : -1;

  return (
    <section className="stack">
      <div className="tools">
        <ReceiptButton projects={fixedProject ? [fixedProject] : projects} projectId={fixedProject?.id ?? null} />
        <div className="seg">
          {([['needs_review', 'To review'], ['reviewed', 'Reviewed'], ['all', 'All']] as const).map(([k, l]) =>
            <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{l}</button>)}
        </div>
        <span className="grow" />
        <Link className="btn" to={printHref} target="_blank"><Icon n="print" />Print</Link>
      </div>
      <div className="tools">
        {!fixedProject && (
          <select className="sel" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
            <option value="">All projects</option><option value="none">General / overhead</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <input className="sel" type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month" />
        {month && <button className="lnk" onClick={() => setMonth('')}>Any month</button>}
        <label className="search"><Icon n="search" className="mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Vendor, note, who" aria-label="Search receipts" /></label>
      </div>

      {pending.length > 0 && (
        <>
          <div className="day">On this device · {pending.length} not uploaded yet</div>
          <div className="ph">{pending.map((it) => <PendingThumb key={it.id} it={it} />)}</div>
        </>
      )}
      {list.stale && <div className="note">{offline ? 'Offline: showing receipts from your last visit. New receipts are saved on this phone.' : list.error}</div>}

      {receipts.length > 0 && (
        <div className="card flush">
          <div className="sumrow"><span>{receipts.length} receipt{receipts.length > 1 ? 's' : ''}</span><span className="grow" /><b>{money(total)}</b>{missing > 0 && <span className="small wait-t">{missing} without a total</span>}</div>
          <div className="list">
            {receipts.map((r) => (
              <button key={r.id} className="row rec" onClick={() => setOpen(r)}>
                <span className="thumb tiny"><img src={r.thumbUrl} alt="" loading="lazy" /></span>
                <span className="grow">
                  <span className="t">{r.vendor || <span className="mute">No vendor yet</span>}</span>
                  <span className="small mute">{fmtYmd(r.receiptDate ?? r.createdAt.slice(0, 10))} · {r.projectName ?? 'General'} · {r.category} · {r.createdBy.name}</span>
                </span>
                <span className="amt">{money(r.amountCents)}</span>
                <span className={`chip ${r.status === 'reviewed' ? 'c-ok' : 'c-warn'}`}>{r.status === 'reviewed' ? 'Reviewed' : 'To review'}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {list.data && !receipts.length && !pending.length && (
        <Empty icon="receipt" title={status === 'needs_review' ? 'Nothing to review' : 'No receipts'}>
          {status === 'needs_review' ? 'Every receipt has been reviewed.' : 'Take a picture of a receipt to add it.'}
        </Empty>
      )}
      {open && (
        <ReceiptModal key={open.id} receipt={open} projects={projects}
          onClose={() => setOpen(null)}
          onChanged={(r, next) => {
            list.setData({ receipts: r ? receipts.map((x) => (x.id === r.id ? r : x)) : receipts.filter((x) => x.id !== open.id) });
            if (next) { const n = receipts[idx + 1]; setOpen(n ?? null); } else if (!r) setOpen(null); else setOpen(r);
            void list.reload();
          }} />
      )}
    </section>
  );
}

function ReceiptModal({ receipt: r, projects, onClose, onChanged }: { receipt: Receipt; projects: Project[]; onClose: () => void; onChanged: (r: Receipt | null, next?: boolean) => void }) {
  const { me, can, toast } = useApp();
  const reviewer = can('receipt.review');
  const editable = reviewer || (r.createdBy.id === me?.user.id && r.status === 'needs_review');
  const [f, setF] = useState({
    projectId: r.projectId ?? '', vendor: r.vendor, amount: centsToInput(r.amountCents), tax: centsToInput(r.taxCents),
    receiptDate: r.receiptDate ?? '', category: r.category, paymentMethod: r.paymentMethod, notes: r.notes,
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = useCallback(async (status?: 'reviewed' | 'needs_review', next = false) => {
    const amountCents = parseMoney(f.amount), taxCents = parseMoney(f.tax);
    if (Number.isNaN(amountCents) || Number.isNaN(taxCents)) { setErr('Enter amounts like 184.37'); return; }
    if (status === 'reviewed' && (amountCents == null || !f.vendor.trim())) { setErr('Add the vendor and total before marking it reviewed.'); return; }
    setBusy(true); setErr(null);
    try {
      const res = await api.updateReceipt(r.id, {
        projectId: f.projectId || null, vendor: f.vendor, amountCents, taxCents, receiptDate: f.receiptDate || null,
        category: f.category, paymentMethod: f.paymentMethod, notes: f.notes, ...(status ? { status } : {}), version: r.version,
      });
      toast(status === 'reviewed' ? 'Marked reviewed' : 'Saved');
      onChanged(res.receipt, next);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not save'); } finally { setBusy(false); }
  }, [f, r, toast, onChanged]);

  async function remove() {
    try {
      await api.deleteReceipt(r.id); onChanged(null);
      toast('Receipt removed', { label: 'Undo', run: () => void api.restoreReceipt(r.id).then((x) => onChanged(x.receipt)) });
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not remove'); }
  }

  return (
    <Modal title={r.vendor || 'Receipt'} onClose={onClose} wide>
      <div className="split">
        <a className="viewer tall" href={r.url} target="_blank" rel="noreferrer" title="Open full size"><img src={r.url} alt="Receipt" /></a>
        <div className="stack">
          <div className="small mute">
            Captured by {r.createdBy.name} · {fmtYmd(r.createdAt.slice(0, 10))}
            {r.reviewedBy && <> · reviewed by {r.reviewedBy.name}</>}
          </div>
          <fieldset className="fg" disabled={!editable || busy}>
            <Field label="Project" full>
              <select value={f.projectId} onChange={set('projectId')}><option value="">General / overhead</option>
                {r.projectId && !projects.some((p) => p.id === r.projectId) && <option value={r.projectId}>{r.projectName}</option>}
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            </Field>
            <Field label="Vendor"><input value={f.vendor} onChange={set('vendor')} maxLength={140} /></Field>
            <Field label="Date"><input type="date" value={f.receiptDate} onChange={set('receiptDate')} /></Field>
            <Field label="Total"><input value={f.amount} onChange={set('amount')} inputMode="decimal" placeholder="0.00" /></Field>
            <Field label="Tax (optional)"><input value={f.tax} onChange={set('tax')} inputMode="decimal" placeholder="0.00" /></Field>
            <Field label="Category"><select value={f.category} onChange={set('category')}>{RECEIPT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Paid with"><select value={f.paymentMethod} onChange={set('paymentMethod')}>{PAYMENT_METHODS.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Notes" full><textarea rows={2} value={f.notes} onChange={set('notes')} maxLength={1000} /></Field>
          </fieldset>
          {!editable && <div className="note">{r.status === 'reviewed' ? 'Reviewed. Ask the office if something needs changing.' : 'Only the person who took it, or the office, can edit this receipt.'}</div>}
          {err && <div className="err">{err}</div>}
        </div>
      </div>
      <div className="acts spread">
        <div className="tools">
          <a className="btn" href={r.originalUrl}><Icon n="download" />Original ({fmtBytes(r.bytes)})</a>
          {editable && <button className="btn" onClick={() => void remove()}><Icon n="trash" />Remove</button>}
        </div>
        <div className="tools">
          {editable && <button className="btn" disabled={busy} onClick={() => void save()}>Save</button>}
          {reviewer && r.status === 'needs_review' && <button className="btn pri" disabled={busy} onClick={() => void save('reviewed', true)}><Icon n="check" />Mark reviewed</button>}
          {reviewer && r.status === 'reviewed' && <button className="btn" disabled={busy} onClick={() => void save('needs_review')}>Reopen</button>}
        </div>
      </div>
    </Modal>
  );
}

/** Printable receipts: a summary table, and optionally a copy of each receipt picture. */
export function ReceiptsPrint() {
  const [sp] = useSearchParams();
  const { me } = useApp();
  const filters = Object.fromEntries(sp.entries());
  const [withPics, setWithPics] = useState(true);
  const [data, setData] = useState<Receipt[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.receipts({ ...filters, limit: '500' }).then((r) => setData(r.receipts), (e) => setErr(e.message)); }, [sp.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="print-page"><div className="err">{err}</div></div>;
  if (!data) return <div className="print-page mute">Preparing…</div>;
  const total = data.reduce((s, r) => s + (r.amountCents ?? 0), 0);
  const byCat = Object.entries(data.reduce<Record<string, number>>((m, r) => { m[r.category] = (m[r.category] ?? 0) + (r.amountCents ?? 0); return m; }, {})).sort((a, b) => b[1] - a[1]);
  const range = filters.from ? `${fmtYmd(filters.from)} – ${fmtYmd(filters.to ?? null)}` : 'All dates';
  const scope = filters.projectId === 'none' ? 'General / overhead' : filters.projectId ? (data[0]?.projectName ?? 'Project') : 'All projects';
  return (
    <div className="print-page">
      <div className="no-print tools">
        <button className="btn pri" onClick={() => window.print()}><Icon n="print" />Print</button>
        <label className="chk"><input type="checkbox" checked={withPics} onChange={(e) => setWithPics(e.target.checked)} /> Include receipt pictures</label>
        <span className="mute small">Use your browser's print dialog to print or save as PDF.</span>
      </div>
      <header className="ph-head">
        <div><h1>Receipts</h1><div>{me?.company.name} · {scope} · {range}{filters.status && filters.status !== 'all' ? ` · ${filters.status === 'reviewed' ? 'Reviewed' : 'To review'}` : ''}</div></div>
        <div className="r">Printed {new Date().toLocaleString()}<br />{data.length} receipts · {money(total)}</div>
      </header>
      <table className="ptable">
        <thead><tr><th>Date</th><th>Vendor</th><th>Project</th><th>Category</th><th>Paid with</th><th>By</th><th>Status</th><th className="num">Total</th></tr></thead>
        <tbody>{data.map((r) => (
          <tr key={r.id}><td>{fmtYmd(r.receiptDate ?? r.createdAt.slice(0, 10))}</td><td>{r.vendor || '—'}</td><td>{r.projectName ?? 'General'}</td><td>{r.category}</td><td>{r.paymentMethod}</td><td>{r.createdBy.name}</td><td>{r.status === 'reviewed' ? 'Reviewed' : 'To review'}</td><td className="num">{money(r.amountCents)}</td></tr>
        ))}</tbody>
        <tfoot>
          {byCat.map(([c, v]) => <tr key={c} className="sub"><td colSpan={7}>{c}</td><td className="num">{money(v)}</td></tr>)}
          <tr><td colSpan={7}><b>Total</b></td><td className="num"><b>{money(total)}</b></td></tr>
        </tfoot>
      </table>
      {withPics && (
        <div className="pics">
          {data.map((r) => (
            <figure key={r.id} className="pic">
              <img src={r.url} alt="" />
              <figcaption><b>{r.vendor || 'Receipt'}</b> · {fmtYmd(r.receiptDate ?? r.createdAt.slice(0, 10))} · {money(r.amountCents)} · {r.projectName ?? 'General'}</figcaption>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
