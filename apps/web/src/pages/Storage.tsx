import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { CompanyPlan, PlanCatalog, Project, StorageCategory } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { Icon, Modal, money } from '../components/ui';
import { useApp, useCached } from '../state';

/*
 * Plan and storage. What counts: the original files people upload, in every project, archived
 * ones included, until removed. What does not: thumbnails, previews and backups the app makes.
 * Nothing is charged or deleted automatically. Plan changes here are SIMULATED: no billing.
 */
export const fmtGB = (b: number) => {
  if (b >= 1e9) return `${Number((b / 1e9).toFixed(b >= 1e11 ? 0 : 1))} GB`; // 50 GB, 12.5 GB
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  return `${Math.max(0, Math.round(b / 1e3))} KB`;
};
const CAT_LABEL: Record<StorageCategory, string> = { photos: 'Photos', receipts: 'Receipts', invoices: 'Invoice files', documents: 'Documents', inspections: 'Inspection photos and reports' };
const CAT_COLOR: Record<StorageCategory, string> = { photos: 'var(--acc)', receipts: '#0d9488', invoices: '#2563eb', documents: '#8b5cf6', inspections: '#ca8a04' };

export function StoragePage() {
  const { can } = useApp();
  const s = useCached('storage', () => api.storage(), []);
  const plan = useCached('plan', () => api.plan(), []);
  const [changing, setChanging] = useState(false);
  const [exporting, setExporting] = useState<Project | { id: string; name: string } | null>(null);
  const u = s.data?.usage;
  const level = !u ? 0 : u.percent >= 100 ? 100 : u.percent >= 95 ? 95 : u.percent >= 80 ? 80 : 0;
  return (
    <>
      <div className="tools"><h1 className="h1 grow">Plan and storage</h1></div>
      {s.error && !u && <div className="err">{s.error}</div>}
      {u && (
        <section className={`card storage ${level ? `lvl-${level}` : ''}`}>
          <div className="hd"><h2 className="h2">Storage</h2><span className="sp" /><span className="big-n">{fmtGB(u.usedBytes)} <span className="mute">of {fmtGB(u.allowanceBytes)}</span></span></div>
          <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, u.percent)} aria-label="Storage used">
            {u.categories.filter((c) => c.bytes).map((c) => <i key={c.category} style={{ width: `${Math.min(100, (c.bytes / u.allowanceBytes) * 100)}%`, background: CAT_COLOR[c.category] }} title={`${CAT_LABEL[c.category]}: ${fmtGB(c.bytes)}`} />)}
            <b className="m80" title="80%" /><b className="m95" title="95%" />
          </div>
          <div className="small mute">{u.percent < 0.1 && u.usedBytes > 0 ? 'Less than 0.1%' : `${u.percent}%`} used · {fmtGB(Math.max(0, u.allowanceBytes - u.usedBytes))} free</div>
          {level > 0 && <div className={`note ${level >= 95 ? 'bad' : 'warn'}`}>
            {level >= 100 ? 'Storage is full.' : `Storage is over ${level}% full.`} Nothing will be deleted or charged automatically.
            {can('plan.manage') ? ' Add storage below, or export and remove finished projects.' : ' Ask an owner to add storage, or export and remove finished projects.'}</div>}
          <div className="legend">{u.categories.map((c) => (
            <div key={c.category} className="lg"><i style={{ background: CAT_COLOR[c.category] }} /><span className="grow">{CAT_LABEL[c.category]}</span><span className="mute small">{c.files} files</span><b>{fmtGB(c.bytes)}</b></div>
          ))}</div>
          <p className="mute small">Counts the original files your team uploaded, including archived projects, until they are removed. Thumbnails, previews and backups are not counted. Removed items waiting out their restore period are not counted.</p>
        </section>
      )}
      {u && (
        <section className="card flush">
          <div className="sumrow"><b>By project</b><span className="mute small">Largest first</span></div>
          <div className="list">
            {u.projects.map((p) => (
              <div key={p.id} className="row rec">
                <Link to={`/projects/${p.id}`} className="grow lnk-row"><span className="t">{p.name}{p.status === 'archived' && <span className="chip c-n sm-chip">Archived</span>}</span><span className="small mute">{p.files} files</span></Link>
                <span className="bar-s"><i style={{ width: `${u.usedBytes ? Math.max(2, (p.bytes / u.usedBytes) * 100) : 0}%` }} /></span>
                <b className="amt">{fmtGB(p.bytes)}</b>
                {can('project.export') && <button className="btn sm" aria-label={`Export ${p.name}`} onClick={() => setExporting(p)}><Icon n="download" /><span className="hide-s">Export</span></button>}
              </div>
            ))}
            {u.unassigned.files > 0 && <div className="row rec"><span className="grow"><span className="t">Not linked to a project</span><span className="small mute">{u.unassigned.files} receipts and invoices</span></span><b className="amt">{fmtGB(u.unassigned.bytes)}</b></div>}
          </div>
        </section>
      )}
      {plan.data && <PlanCard current={plan.data.current} catalog={plan.data.catalog} onChange={() => setChanging(true)} canChange={can('plan.manage')} />}
      {changing && plan.data && <ChangePlan current={plan.data.current} catalog={plan.data.catalog} onClose={(changed) => { setChanging(false); if (changed) { void plan.reload(); void s.reload(); } }} />}
      {exporting && <ExportProject project={exporting} onClose={() => setExporting(null)} />}
    </>
  );
}

function PlanCard({ current, catalog, onChange, canChange }: { current: CompanyPlan; catalog: PlanCatalog; onChange: () => void; canChange: boolean }) {
  const p = current.plan;
  return (
    <section className="card">
      <div className="hd"><h2 className="h2">Plan</h2><span className="chip c-sub">Simulated · no billing connected</span><span className="sp" />{canChange && <button className="btn sm" onClick={onChange}>Change plan or storage</button>}</div>
      <div className="plan-now">
        <div><span className="big-n">{p.name}</span><div className="mute small">{money(p.priceCents)}/month · {fmtGB(p.storageBytes)} · up to {p.maxUsers} user{p.maxUsers > 1 ? 's' : ''}</div></div>
        <div><span className="big-n">{current.users}<span className="mute"> / {p.maxUsers}</span></span><div className="mute small">users{current.pendingInvites ? ` · ${current.pendingInvites} invite${current.pendingInvites > 1 ? 's' : ''} pending` : ''}</div></div>
        <div><span className="big-n">{money(current.monthlyCents)}</span><div className="mute small">per month{current.storageAddons.length ? ' with extra storage' : ''}</div></div>
      </div>
      {current.storageAddons.length > 0 && <div className="small">Extra storage: {current.storageAddons.map((a) => `${a.quantity} × ${fmtGB(a.bytes)} (${money(a.priceCents)}/month each)`).join(', ')}</div>}
      <div className="addons">
        <div className="small"><b>Included in every plan:</b> projects, photos with offline capture, receipts, incoming invoices, schedule and lookahead, inspections, documents, exports, activity log.</div>
        <div className="small mute"><b>Optional add-ons (not available yet):</b> {catalog.featureAddons.map((f) => f.name).join(', ')}.</div>
      </div>
    </section>
  );
}

function ChangePlan({ current, catalog, onClose }: { current: CompanyPlan; catalog: PlanCatalog; onClose: (changed: boolean) => void }) {
  const { toast } = useApp();
  const [planId, setPlanId] = useState(current.plan.id);
  const [addons, setAddons] = useState<Record<string, number>>(Object.fromEntries(current.storageAddons.map((a) => [a.id, a.quantity])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const plan = catalog.plans.find((p) => p.id === planId)!;
  const extraBytes = catalog.storageAddons.reduce((s, a) => s + a.bytes * (addons[a.id] ?? 0), 0);
  const total = plan.priceCents + catalog.storageAddons.reduce((s, a) => s + a.priceCents * (addons[a.id] ?? 0), 0);
  async function save() {
    setBusy(true); setErr(null);
    try { await api.setPlan({ planId, storageAddons: addons }); toast('Plan updated (simulated, nothing charged)'); onClose(true); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not change plan'); setBusy(false); }
  }
  return (
    <Modal title="Change plan or storage" onClose={() => onClose(false)} wide>
      <div className="note">Billing is not connected. This changes the plan for testing only; nothing is charged.</div>
      <div className="plans">
        {catalog.plans.map((p) => (
          <button key={p.id} className={`plan ${planId === p.id ? 'on' : ''}`} onClick={() => setPlanId(p.id)} aria-pressed={planId === p.id}>
            <b>{p.name}</b><span className="big-n">{money(p.priceCents)}<span className="mute small">/month</span></span>
            <span className="small">{p.maxUsers === 1 ? '1 user' : `Up to ${p.maxUsers} users`}</span><span className="small">{fmtGB(p.storageBytes)} {p.maxUsers > 1 ? 'shared ' : ''}storage</span>
            {current.users > p.maxUsers && <span className="small c-bad-t">You have {current.users} users</span>}
          </button>
        ))}
      </div>
      <h3 className="h2">Extra storage</h3>
      <div className="list">
        {catalog.storageAddons.map((a) => (
          <div key={a.id} className="row">
            <span className="grow"><span className="t">+{fmtGB(a.bytes)}</span><span className="small mute">{money(a.priceCents)}/month each</span></span>
            <button className="btn sm" aria-label={`Fewer ${fmtGB(a.bytes)} blocks`} disabled={!addons[a.id]} onClick={() => setAddons({ ...addons, [a.id]: Math.max(0, (addons[a.id] ?? 0) - 1) })}>−</button>
            <b className="qty">{addons[a.id] ?? 0}</b>
            <button className="btn sm" aria-label={`More ${fmtGB(a.bytes)} blocks`} onClick={() => setAddons({ ...addons, [a.id]: (addons[a.id] ?? 0) + 1 })}>+</button>
          </div>
        ))}
      </div>
      <div className="sumrow"><span className="grow">{plan.name} · {fmtGB(plan.storageBytes + extraBytes)} total storage</span><b>{money(total)}/month</b></div>
      {err && <div className="err" role="alert">{err}</div>}
      <div className="acts"><button className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn pri" disabled={busy || current.users > plan.maxUsers} onClick={() => void save()}>Save (simulated)</button></div>
    </Modal>
  );
}

/** Download everything in a project as one zip. Location is removed from pictures unless chosen otherwise. */
export function ExportProject({ project, onClose }: { project: { id: string; name: string }; onClose: () => void }) {
  const [location, setLocation] = useState<'remove' | 'keep'>('remove');
  return (
    <Modal title={`Export ${project.name}`} onClose={onClose}>
      <div className="stack">
        <p>One zip file with every original photo, receipt, invoice file, document and inspection attachment, plus spreadsheets (CSV) of all records and the activity log. It opens without this app.</p>
        <fieldset className="stack radio">
          <legend><b>Photo locations</b></legend>
          <label className="chk"><input type="radio" name="loc" checked={location === 'remove'} onChange={() => setLocation('remove')} /><span><b>Remove locations</b> (recommended for sharing outside the company)<br /><span className="small mute">GPS positions are taken out of the pictures in the zip. Your stored originals keep them.</span></span></label>
          <label className="chk"><input type="radio" name="loc" checked={location === 'keep'} onChange={() => setLocation('keep')} /><span><b>Keep locations</b><br /><span className="small mute">For your own records. Pictures may show where they were taken.</span></span></label>
        </fieldset>
        <p className="small mute">Large projects can take a few minutes. The export is recorded in the activity log. Exporting does not remove anything.</p>
        <div className="acts"><button className="btn" onClick={onClose}>Close</button>
          <a className="btn pri" href={api.exportUrl(project.id, location)} download onClick={() => setTimeout(onClose, 300)}><Icon n="download" />Download zip</a></div>
      </div>
    </Modal>
  );
}

/** Storage alerts at the top of every page, for people who can see storage. */
export function NotificationBanner() {
  const { can, me } = useApp();
  const n = useCached('notifications', () => api.notifications(), [me?.user.id]);
  const { pathname } = useLocation();
  // The storage page shows its own notice, so storage alerts are not repeated there.
  const list = (n.data?.notifications ?? []).filter((x) => !(pathname === '/storage' && x.kind.startsWith('storage.')));
  if (!list.length) return null;
  return (
    <div className="banners">
      {list.map((x) => (
        <div key={x.id} className={`banner ${x.kind.endsWith('95') || x.kind.endsWith('100') ? 'bad' : 'warn'}`} role="status">
          <Icon n="alert" />
          <span className="grow"><b>{x.title}.</b> {x.body}</span>
          {can('storage.view') && <Link className="btn sm" to="/storage">See storage</Link>}
          <button className="btn sm ghost" aria-label="Dismiss" onClick={() => void api.dismissNotification(x.id).then(() => n.reload())}><Icon n="x" /></button>
        </div>
      ))}
    </div>
  );
}
