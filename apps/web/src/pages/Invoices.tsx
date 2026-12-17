import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Invoice, Project } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { addDays, centsToInput, Confirm, Empty, Field, fmtBytes, fmtYmd, Icon, Modal, money, parseMoney, today } from '../components/ui';
import { useApp, useCached } from '../state';

/*
 * Incoming invoices: bills from suppliers and subcontractors. Tracking only: nothing is paid
 * from here and no accounting entries are made (founder restriction).
 */
const LABEL: Record<Invoice['status'], string> = { received: 'Received', approved: 'Approved', paid: 'Paid', disputed: 'Disputed', void: 'Void' };
const CHIP: Record<Invoice['status'], string> = { received: 'c-sub', approved: 'c-warn', paid: 'c-ok', disputed: 'c-bad', void: 'c-n' };
const isOpen = (i: Invoice) => ['received', 'approved', 'disputed'].includes(i.status);
const overdue = (i: Invoice) => isOpen(i) && !!i.dueDate && i.dueDate < today();
const dueSoon = (i: Invoice) => isOpen(i) && !!i.dueDate && !overdue(i) && i.dueDate <= addDays(today(), 7);

export function Invoices() {
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Invoice | 'new' | null>(null);
  const projects = useCached('projects:current:', () => api.projects('current'), []).data?.projects ?? [];
  const list = useCached(`invoices:${status}:${q}`, () => api.invoices({ status, q }), [status, q]);
  const all = useCached('invoices:open:', () => api.invoices({ status: 'open' }), []);
  const invoices = list.data?.invoices ?? [];
  const open = all.data?.invoices ?? [];
  const sum = (xs: Invoice[]) => xs.reduce((s, i) => s + i.amountCents, 0);
  const reload = () => { void list.reload(); void all.reload(); };

  return (
    <>
      <div className="tools">
        <h1 className="h1 grow">Incoming invoices</h1>
        <Link className="btn" to={`/print/invoices?status=${status}`} target="_blank"><Icon n="print" />Print</Link>
        <button className="btn pri" onClick={() => setEditing('new')}><Icon n="plus" />Add invoice</button>
      </div>
      <div className="kpis">
        <button className="kpi" onClick={() => setStatus('open')}><span className="v">{money(sum(open))}</span><span className="l">Owed · {open.length} open</span></button>
        <button className={`kpi ${open.some(overdue) ? 'warn' : ''}`} onClick={() => setStatus('overdue')}><span className="v">{money(sum(open.filter(overdue)))}</span><span className="l">Overdue · {open.filter(overdue).length}</span></button>
        <div className="kpi"><span className="v">{money(sum(open.filter(dueSoon)))}</span><span className="l">Due in 7 days · {open.filter(dueSoon).length}</span></div>
        <button className="kpi" onClick={() => setStatus('approved')}><span className="v">{money(sum(open.filter((i) => i.status === 'approved')))}</span><span className="l">Approved, not paid</span></button>
      </div>
      <div className="tools">
        <div className="seg">
          {[['open', 'Open'], ['overdue', 'Overdue'], ['received', 'Received'], ['approved', 'Approved'], ['disputed', 'Disputed'], ['paid', 'Paid'], ['all', 'All']].map(([k, l]) =>
            <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k!)}>{l}</button>)}
        </div>
        <label className="search"><Icon n="search" className="mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Vendor, invoice number, note" aria-label="Search invoices" /></label>
      </div>
      {list.stale && <div className="note">Offline: invoices from your last visit. Changes need signal.</div>}
      {invoices.length > 0 && (
        <div className="card flush">
          <div className="sumrow"><span>{invoices.length} invoice{invoices.length > 1 ? 's' : ''}</span><span className="grow" /><b>{money(sum(invoices))}</b></div>
          <div className="list">
            {invoices.map((i) => (
              <button key={i.id} className="row rec" onClick={() => setEditing(i)}>
                <span className="ty"><Icon n={i.file ? 'paperclip' : 'invoice'} /></span>
                <span className="grow">
                  <span className="t">{i.vendor}{i.invoiceNumber && <span className="mute"> #{i.invoiceNumber}</span>}</span>
                  <span className="small mute">{i.projectName ?? 'No project'} · {i.dueDate ? <span className={overdue(i) ? 'bad-t' : dueSoon(i) ? 'wait-t' : ''}>due {fmtYmd(i.dueDate)}{overdue(i) ? ' · overdue' : ''}</span> : 'no due date'}{i.status === 'paid' && i.paidDate ? ` · paid ${fmtYmd(i.paidDate)}` : ''}</span>
                </span>
                <span className="amt">{money(i.amountCents)}</span>
                <span className={`chip ${CHIP[i.status]}`}>{LABEL[i.status]}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {list.data && !invoices.length && <Empty icon="invoice" title={status === 'overdue' ? 'Nothing overdue' : 'No invoices here'}>Add bills from suppliers and subcontractors to track them until paid.</Empty>}
      {editing && <InvoiceForm invoice={editing === 'new' ? null : editing} projects={projects} onClose={() => setEditing(null)} onSaved={() => { reload(); }} />}
    </>
  );
}

function InvoiceForm({ invoice, projects, onClose, onSaved }: { invoice: Invoice | null; projects: Project[]; onClose: () => void; onSaved: () => void }) {
  const { toast } = useApp();
  const [id] = useState(() => invoice?.id ?? crypto.randomUUID()); // stable: a retry never creates a second invoice
  const [cur, setCur] = useState(invoice);
  const [f, setF] = useState({
    projectId: invoice?.projectId ?? '', vendor: invoice?.vendor ?? '', invoiceNumber: invoice?.invoiceNumber ?? '',
    invoiceDate: invoice?.invoiceDate ?? today(), dueDate: invoice?.dueDate ?? '', amount: centsToInput(invoice?.amountCents), notes: invoice?.notes ?? '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    const amountCents = parseMoney(f.amount);
    if (amountCents == null || Number.isNaN(amountCents)) { setErr('Enter the invoice total, like 6400.00'); return; }
    setBusy(true); setErr(null);
    try {
      const body = { projectId: f.projectId || null, vendor: f.vendor, invoiceNumber: f.invoiceNumber, invoiceDate: f.invoiceDate || null, dueDate: f.dueDate || null, amountCents, notes: f.notes };
      let saved = cur ? (await api.updateInvoice(id, { ...body, version: cur.version })).invoice : (await api.createInvoice({ id, ...body })).invoice;
      setCur(saved);
      if (file) saved = (await api.attachInvoiceFile(id, file)).invoice;
      toast(cur ? 'Invoice saved' : 'Invoice added');
      onSaved(); onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not save'); } finally { setBusy(false); }
  }

  async function setStatus(status: Invoice['status']) {
    if (!cur) return;
    setBusy(true);
    try { const r = await api.updateInvoice(id, { status, version: cur.version }); setCur(r.invoice); toast(`Marked ${LABEL[status].toLowerCase()}`); onSaved(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not update'); } finally { setBusy(false); }
  }

  /** People who manage invoices can correct the date a bill was paid. */
  async function setPaidDate(paidDate: string) {
    if (!cur) return;
    setBusy(true);
    try { const r = await api.updateInvoice(id, { paidDate, version: cur.version }); setCur(r.invoice); toast(`Payment date set to ${fmtYmd(paidDate)}`); onSaved(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not update'); } finally { setBusy(false); }
  }

  async function remove() {
    try {
      await api.deleteInvoice(id); onSaved(); onClose();
      toast('Invoice removed', { label: 'Undo', run: () => void api.restoreInvoice(id).then(onSaved) });
    } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not remove'); }
  }

  const next: Partial<Record<Invoice['status'], [Invoice['status'], string][]>> = {
    received: [['approved', 'Approve'], ['disputed', 'Dispute'], ['paid', 'Mark paid']],
    approved: [['paid', 'Mark paid'], ['disputed', 'Dispute']],
    disputed: [['approved', 'Approve'], ['received', 'Back to received']],
    paid: [['approved', 'Not paid after all']],
  };

  return (
    <Modal title={cur ? `${cur.vendor}${cur.invoiceNumber ? ` #${cur.invoiceNumber}` : ''}` : 'Add incoming invoice'} onClose={onClose}>
      {cur && (
        <div className="tools">
          <span className={`chip ${CHIP[cur.status]}`}>{LABEL[cur.status]}</span>
          {cur.status === 'paid' && (
            <label className="small mute paid-on">Paid on
              <input type="date" aria-label="Payment date" value={cur.paidDate ?? ''} max={new Date().toISOString().slice(0, 10)} disabled={busy}
                onChange={(e) => e.target.value && void setPaidDate(e.target.value)} />
            </label>
          )}
          <span className="grow" />
          {(next[cur.status] ?? []).map(([s, l]) => <button key={s} className={`btn sm ${s === 'paid' ? 'pri' : ''}`} disabled={busy} onClick={() => void setStatus(s)}>{l}</button>)}
        </div>
      )}
      <form onSubmit={submit} className="stack">
        <div className="fg">
          <Field label="Vendor or subcontractor" full><input required maxLength={140} value={f.vendor} onChange={set('vendor')} data-autofocus /></Field>
          <Field label="Invoice number"><input maxLength={60} value={f.invoiceNumber} onChange={set('invoiceNumber')} /></Field>
          <Field label="Total"><input required inputMode="decimal" value={f.amount} onChange={set('amount')} placeholder="0.00" /></Field>
          <Field label="Invoice date"><input type="date" value={f.invoiceDate} onChange={set('invoiceDate')} /></Field>
          <Field label="Due date"><input type="date" value={f.dueDate} onChange={set('dueDate')} /></Field>
          <Field label="Project" full>
            <select value={f.projectId} onChange={set('projectId')}><option value="">No project</option>
              {cur?.projectId && !projects.some((p) => p.id === cur.projectId) && <option value={cur.projectId}>{cur.projectName}</option>}
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </Field>
          <Field label="Notes" full><textarea rows={2} maxLength={1000} value={f.notes} onChange={set('notes')} /></Field>
          <Field label="Attachment (PDF or photo)" full hint={cur?.file ? `Current: ${cur.file.name}. Choosing a file replaces it; the old one is kept in the history.` : undefined}>
            <input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
        </div>
        {cur?.file && <a className="lnk" href={cur.file.url} target="_blank" rel="noreferrer"><Icon n="paperclip" />Open {cur.file.name} ({fmtBytes(cur.file.bytes)})</a>}
        {err && <div className="err">{err}</div>}
        <div className="acts spread">
          <div>{cur && <button type="button" className="btn" onClick={() => setConfirmDel(true)}><Icon n="trash" />Remove</button>}</div>
          <div className="tools"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>{busy ? 'Saving…' : cur ? 'Save' : 'Add invoice'}</button></div>
        </div>
      </form>
      {confirmDel && <Confirm title="Remove this invoice?" action="Remove" danger onYes={() => void remove()} onClose={() => setConfirmDel(false)}>It disappears from lists. The record and its history are kept, and you can undo right after.</Confirm>}
    </Modal>
  );
}

export function InvoicesPrint() {
  const [sp] = useSearchParams();
  const { me } = useApp();
  const status = sp.get('status') || 'open';
  const [data, setData] = useState<Invoice[] | null>(null);
  useEffect(() => { void api.invoices({ status }).then((r) => setData(r.invoices)); }, [status]);
  const total = useMemo(() => (data ?? []).reduce((s, i) => s + i.amountCents, 0), [data]);
  if (!data) return <div className="print-page mute">Preparing…</div>;
  return (
    <div className="print-page">
      <div className="no-print tools"><button className="btn pri" onClick={() => window.print()}><Icon n="print" />Print</button></div>
      <header className="ph-head">
        <div><h1>Incoming invoices</h1><div>{me?.company.name} · {status === 'all' ? 'All' : status[0]!.toUpperCase() + status.slice(1)}</div></div>
        <div className="r">Printed {new Date().toLocaleString()}<br />{data.length} invoices · {money(total)}</div>
      </header>
      <table className="ptable">
        <thead><tr><th>Vendor</th><th>Number</th><th>Project</th><th>Invoice date</th><th>Due</th><th>Status</th><th className="num">Amount</th></tr></thead>
        <tbody>{data.map((i) => (
          <tr key={i.id}><td>{i.vendor}</td><td>{i.invoiceNumber || '—'}</td><td>{i.projectName ?? '—'}</td><td>{fmtYmd(i.invoiceDate)}</td>
            <td>{fmtYmd(i.dueDate)}{overdue(i) ? ' (overdue)' : ''}</td><td>{LABEL[i.status]}{i.paidDate ? ` ${fmtYmd(i.paidDate)}` : ''}</td><td className="num">{money(i.amountCents)}</td></tr>
        ))}</tbody>
        <tfoot><tr><td colSpan={6}><b>Total</b></td><td className="num"><b>{money(total)}</b></td></tr></tfoot>
      </table>
      <p className="small">For tracking only. This is not an accounting statement.</p>
    </div>
  );
}
