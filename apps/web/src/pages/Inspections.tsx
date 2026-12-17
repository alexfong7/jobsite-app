import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  INSPECTION_KIND_LABEL, INSPECTION_KINDS, INSPECTION_STATUS_LABEL,
  type Correction, type Inspection, type InspectionKind, type InspectionTemplate, type InspectionTemplateItem, type Member, type Project,
} from '@jobsite/shared';
import { api, ApiError } from '../api';
import { Confirm, Empty, Field, fmtBytes, fmtYmd, Icon, Modal, today } from '../components/ui';
import { preparePhoto } from '../offline/image';
import { useApp, useCached } from '../state';

/*
 * Inspection tracker for one project: an editable checklist. Each inspection keeps every visit
 * (reinspections included), corrections to tick off, and attached photos and inspection reports.
 * Dates show up on the schedule's calendar and lookahead.
 */
export const STATUS_CHIP: Record<Inspection['status'], string> = {
  not_scheduled: 'c-n', scheduled: 'c-insp', passed: 'c-ok', failed: 'c-bad', partial: 'c-warn', not_applicable: 'c-n',
};
const KIND_CHIP: Record<InspectionKind, string> = { required: '', special: 'c-sub', qc: 'c-n' };
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not save');

export function InspectionsSection({ project, openId }: { project: Project; openId?: string | null }) {
  const { can, toast, offline } = useApp();
  const list = useCached(`insp:${project.id}`, () => api.inspections(project.id), [project.id]);
  const members = useCached('members', () => api.members(), []);
  const [open, setOpen] = useState<string | null>(openId ?? null);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reorder, setReorder] = useState(false);
  const manage = can('inspection.manage') && project.status !== 'archived';
  const items = list.data?.inspections ?? [];
  const current = items.find((i) => i.id === open) ?? null;
  useEffect(() => { if (openId) setOpen(openId); }, [openId]);

  const counts = useMemo(() => {
    const needed = items.filter((i) => i.status !== 'not_applicable');
    const next = needed.filter((i) => i.status === 'scheduled' && i.scheduledDate && i.scheduledDate >= today()).sort((a, b) => a.scheduledDate!.localeCompare(b.scheduledDate!))[0];
    return { passed: needed.filter((i) => i.status === 'passed').length, total: needed.length, next, open: items.reduce((s, i) => s + i.openCorrections, 0), failed: needed.filter((i) => i.status === 'failed' || i.status === 'partial').length };
  }, [items]);

  const replace = (ins: Inspection) => list.setData({ inspections: items.map((x) => (x.id === ins.id ? ins : x)) });
  async function move(idx: number, dir: -1 | 1) {
    const ids = items.map((i) => i.id); const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    list.setData({ inspections: ids.map((id) => items.find((x) => x.id === id)!) });
    try { list.setData(await api.reorderInspections(project.id, ids)); } catch (e) { toast(errMsg(e)); void list.reload(); }
  }

  return (
    <section className="stack">
      <div className="tools wrapr">
        {items.length > 0 && <div className="insp-sum"><b>{counts.passed}</b> of {counts.total} passed
          {counts.next && <> · next: <b>{counts.next.name}</b> {fmtYmd(counts.next.scheduledDate)}</>}
          {counts.failed > 0 && <> · <span className="c-bad-t">{counts.failed} need reinspection</span></>}
          {counts.open > 0 && <> · <span className="c-warn-t">{counts.open} open correction{counts.open > 1 ? 's' : ''}</span></>}</div>}
        <span className="grow" />
        {manage && <>
          {items.length > 1 && <button className={`btn sm ${reorder ? 'on' : ''}`} onClick={() => setReorder(!reorder)}><Icon n="list" />{reorder ? 'Done' : 'Reorder'}</button>}
          {items.length > 0 && <button className="btn sm" onClick={() => setSaving(true)}>Save as template</button>}
          <button className="btn sm" onClick={() => setPicking(true)}><Icon n="doc" />Add from template</button>
          <button className="btn sm pri" onClick={() => setAdding(true)}><Icon n="plus" />Add inspection</button>
        </>}
      </div>
      {list.stale && <div className="note">{offline ? 'Offline: inspections from your last visit.' : list.error}</div>}
      {list.data && !items.length && (
        <Empty icon="check" title="No inspections yet">
          {manage ? 'Start from a template for this kind of job, then add, rename, remove or reorder anything.' : 'The office has not set up the inspection list for this project yet.'}
          {manage && <div className="tools center"><button className="btn pri" onClick={() => setPicking(true)}>Choose a starting template</button></div>}
        </Empty>
      )}
      {items.length > 0 && (
        <div className="card flush"><div className="list">
          {items.map((i, idx) => (
            <div key={i.id} className={`row rec insp-row ${i.status === 'not_applicable' ? 'na' : ''}`}>
              {reorder ? (
                <span className="reord">
                  <button className="btn sm ghost" aria-label={`Move ${i.name} up`} disabled={idx === 0} onClick={() => void move(idx, -1)}><Icon n="back" className="up" /></button>
                  <button className="btn sm ghost" aria-label={`Move ${i.name} down`} disabled={idx === items.length - 1} onClick={() => void move(idx, 1)}><Icon n="back" className="down" /></button>
                </span>
              ) : <span className="num">{idx + 1}</span>}
              <button className="grow lnk-row" onClick={() => setOpen(i.id)}>
                <span className={`t ${i.status === 'not_applicable' ? 'strike' : ''}`}>{i.name}
                  {i.kind !== 'required' && <span className={`chip sm-chip ${KIND_CHIP[i.kind]}`}>{INSPECTION_KIND_LABEL[i.kind]}</span>}</span>
                <span className="small mute">{[
                  i.scheduledDate && `${i.status === 'scheduled' ? '' : 'Last: '}${fmtYmd(i.scheduledDate)}${i.scheduledWindow ? ` ${i.scheduledWindow}` : ''}`,
                  i.responsible?.name, i.inspectorOrg || i.inspectorName,
                  i.results.length > 1 && `${i.results.length} visits`,
                  i.files.length > 0 && `${i.files.length} attachment${i.files.length > 1 ? 's' : ''}`,
                ].filter(Boolean).join(' · ') || 'Not scheduled'}</span>
              </button>
              {i.openCorrections > 0 && <span className="chip c-warn">{i.openCorrections} to fix</span>}
              <span className={`chip ${STATUS_CHIP[i.status]}`}>{i.status === 'scheduled' && i.results.some((r) => r.result === 'fail' || r.result === 'partial') ? 'Reinspection' : INSPECTION_STATUS_LABEL[i.status]}</span>
            </div>
          ))}
        </div></div>
      )}
      {current && <InspectionModal key={current.id} ins={current} project={project} members={members.data?.members ?? []} onChange={replace} onClose={() => setOpen(null)}
        onRemoved={() => { setOpen(null); void list.reload(); toast(`Removed "${current.name}"`, { label: 'Undo', run: () => void api.restoreInspection(current.id).then(() => list.reload()) }); }} />}
      {adding && <AddInspection project={project} members={members.data?.members ?? []} onClose={() => setAdding(false)} onAdded={(i) => { setAdding(false); list.setData({ inspections: [...items, i] }); }} />}
      {picking && <TemplatePicker project={project} onClose={() => setPicking(false)} onApplied={(r) => { setPicking(false); list.setData(r); }} />}
      {saving && <SaveTemplate project={project} onClose={() => setSaving(false)} />}
    </section>
  );
}

function AddInspection({ project, members, onClose, onAdded }: { project: Project; members: Member[]; onClose: () => void; onAdded: (i: Inspection) => void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ name: '', kind: 'required' as InspectionKind, scheduledDate: '', responsibleId: '', inspectorOrg: '' });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    try { onAdded((await api.createInspection(project.id, { id, ...f, scheduledDate: f.scheduledDate || null, responsibleId: f.responsibleId || null })).inspection); }
    catch (x) { setErr(errMsg(x)); setBusy(false); }
  }
  return (
    <Modal title="Add inspection" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="fg">
          <Field label="Inspection" full><input required maxLength={140} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Shear wall nailing" data-autofocus /></Field>
          <Field label="Type"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as InspectionKind })}>{INSPECTION_KINDS.map((k) => <option key={k} value={k}>{INSPECTION_KIND_LABEL[k]}</option>)}</select></Field>
          <Field label="Date (optional)"><input type="date" value={f.scheduledDate} onChange={(e) => setF({ ...f, scheduledDate: e.target.value })} /></Field>
          <Field label="Responsible"><select value={f.responsibleId} onChange={(e) => setF({ ...f, responsibleId: e.target.value })}><option value="">Nobody yet</option>{members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</select></Field>
          <Field label="Inspected by"><input maxLength={140} value={f.inspectorOrg} onChange={(e) => setF({ ...f, inspectorOrg: e.target.value })} placeholder="City, agency or our QC" /></Field>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>Add</button></div>
      </form>
    </Modal>
  );
}

function InspectionModal({ ins, project, members, onChange, onClose, onRemoved }: {
  ins: Inspection; project: Project; members: Member[]; onChange: (i: Inspection) => void; onClose: () => void; onRemoved: () => void;
}) {
  const { can, toast } = useApp();
  const manage = can('inspection.manage') && project.status !== 'archived';
  const record = can('inspection.result') && project.status !== 'archived';
  const [f, setF] = useState({
    name: ins.name, kind: ins.kind, scheduledDate: ins.scheduledDate ?? '', scheduledWindow: ins.scheduledWindow, responsibleId: ins.responsible?.id ?? '',
    inspectorName: ins.inspectorName, inspectorOrg: ins.inspectorOrg, inspectorContact: ins.inspectorContact, reference: ins.reference, notes: ins.notes,
  });
  const dirty = JSON.stringify(f) !== JSON.stringify({
    name: ins.name, kind: ins.kind, scheduledDate: ins.scheduledDate ?? '', scheduledWindow: ins.scheduledWindow, responsibleId: ins.responsible?.id ?? '',
    inspectorName: ins.inspectorName, inspectorOrg: ins.inspectorOrg, inspectorContact: ins.inspectorContact, reference: ins.reference, notes: ins.notes,
  });
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save(extra: Record<string, unknown> = {}) {
    setBusy(true);
    try {
      const r = await api.updateInspection(ins.id, { ...f, scheduledDate: f.scheduledDate || null, responsibleId: f.responsibleId || null, ...extra, version: ins.version });
      onChange(r.inspection); toast('Inspection saved');
    } catch (e) { toast(errMsg(e)); } finally { setBusy(false); }
  }
  async function toggleCorrection(resultId: string, version: number, list: Correction[], cid: string) {
    try { onChange((await api.updateResult(resultId, { corrections: list.map((c) => (c.id === cid ? { ...c, done: !c.done } : c)), version })).inspection); }
    catch (e) { toast(errMsg(e)); }
  }
  async function remove() {
    try { await api.deleteInspection(ins.id); onRemoved(); } catch (e) { toast(errMsg(e)); }
  }
  const last = ins.results[ins.results.length - 1];
  const needsReinspection = last && (last.result === 'fail' || last.result === 'partial') && ins.status !== 'scheduled';

  return (
    <Modal title={<span>{ins.name} <span className={`chip ${STATUS_CHIP[ins.status]}`}>{INSPECTION_STATUS_LABEL[ins.status]}</span></span>} onClose={onClose} wide>
      <div className="insp-grid">
        <div className="stack">
          {needsReinspection && <div className="note warn">Failed or partial on {fmtYmd(last!.inspectedOn)}. {manage ? 'Set a new date below to book the reinspection.' : 'The office will book the reinspection.'}</div>}
          <div className="fg">
            {manage && <Field label="Inspection" full><input maxLength={140} value={f.name} onChange={set('name')} /></Field>}
            <Field label="Type"><select disabled={!manage} value={f.kind} onChange={set('kind')}>{INSPECTION_KINDS.map((k) => <option key={k} value={k}>{INSPECTION_KIND_LABEL[k]}</option>)}</select></Field>
            <Field label={needsReinspection ? 'Reinspection date' : 'Date'}><input disabled={!manage} type="date" value={f.scheduledDate} onChange={set('scheduledDate')} /></Field>
            <Field label="Time"><input disabled={!manage} maxLength={40} value={f.scheduledWindow} onChange={set('scheduledWindow')} placeholder="e.g. AM, 8–10 am" /></Field>
            <Field label="Responsible"><select disabled={!manage} value={f.responsibleId} onChange={set('responsibleId')}><option value="">Nobody yet</option>{members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</select></Field>
            <Field label="Inspected by"><input disabled={!manage} maxLength={140} value={f.inspectorOrg} onChange={set('inspectorOrg')} placeholder="Building department, agency, own QC" /></Field>
            <Field label="Inspector"><input disabled={!manage} maxLength={120} value={f.inspectorName} onChange={set('inspectorName')} /></Field>
            <Field label="Contact"><input disabled={!manage} maxLength={140} value={f.inspectorContact} onChange={set('inspectorContact')} placeholder="Phone or email" /></Field>
            <Field label="Permit / request no."><input disabled={!manage} maxLength={80} value={f.reference} onChange={set('reference')} /></Field>
            <Field label="Notes" full><textarea disabled={!manage} rows={2} maxLength={2000} value={f.notes} onChange={set('notes')} /></Field>
          </div>
          {manage && (
            <div className="acts">
              <button className="btn ghost danger" onClick={() => setConfirmRemove(true)}><Icon n="trash" />Remove</button>
              <button className="btn" disabled={busy} onClick={() => void save({ notApplicable: ins.status !== 'not_applicable' })}>{ins.status === 'not_applicable' ? 'Needed after all' : 'Not needed'}</button>
              <span className="sp" />
              <button className="btn pri" disabled={busy || !dirty} onClick={() => void save()}>Save</button>
            </div>
          )}
        </div>
        <div className="stack">
          <div className="hd"><h3 className="h2">Visits and results</h3><span className="sp" />{record && <button className="btn sm pri" onClick={() => setRecording(true)}><Icon n="plus" />Record result</button>}</div>
          {!ins.results.length && <div className="mute small">No result yet.</div>}
          {[...ins.results].reverse().map((r) => (
            <div key={r.id} className="visit">
              <div className="visit-h"><b>{r.attempt === 1 ? 'Inspection' : `Reinspection ${r.attempt - 1}`}</b> · {fmtYmd(r.inspectedOn)}{r.inspectorName && ` · ${r.inspectorName}`}
                <span className={`chip ${r.result === 'pass' ? 'c-ok' : r.result === 'fail' ? 'c-bad' : r.result === 'partial' ? 'c-warn' : 'c-n'}`}>{{ pass: 'Pass', fail: 'Fail', partial: 'Partial', cancelled: 'Cancelled' }[r.result]}</span></div>
              {r.notes && <div className="small">{r.notes}</div>}
              {r.corrections.length > 0 && <div className="corr">{r.corrections.map((c) => (
                <label key={c.id} className="chk"><input type="checkbox" disabled={!record} checked={c.done} onChange={() => void toggleCorrection(r.id, r.version, r.corrections, c.id)} /><span className={c.done ? 'strike' : ''}>{c.text}</span></label>
              ))}</div>}
              <div className="small mute">Recorded by {r.createdBy.name}</div>
            </div>
          ))}
          <Attachments ins={ins} canAdd={record} onChange={onChange} />
        </div>
      </div>
      {recording && <RecordResult ins={ins} onClose={() => setRecording(false)} onSaved={(i) => { setRecording(false); onChange(i); }} />}
      {confirmRemove && <Confirm title={`Remove "${ins.name}"?`} action="Remove" danger onYes={() => { setConfirmRemove(false); void remove(); }} onClose={() => setConfirmRemove(false)}>
        <p>Its results and attachments go with it. You can undo right after.</p></Confirm>}
    </Modal>
  );
}

function RecordResult({ ins, onClose, onSaved }: { ins: Inspection; onClose: () => void; onSaved: (i: Inspection) => void }) {
  const [id] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ inspectedOn: ins.scheduledDate && ins.scheduledDate <= today() ? ins.scheduledDate : today(), result: 'pass', inspectorName: ins.inspectorName, notes: '' });
  const [corrections, setCorrections] = useState<string[]>(['']);
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const needsFix = f.result === 'fail' || f.result === 'partial';
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const list = needsFix ? corrections.map((t) => t.trim()).filter(Boolean).map((text, n) => ({ id: `c${n + 1}`, text, done: false })) : [];
    try { onSaved((await api.recordResult(ins.id, { id, ...f, corrections: list })).inspection); }
    catch (x) { setErr(errMsg(x)); setBusy(false); }
  }
  return (
    <Modal title={`Result: ${ins.name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="seg big" role="radiogroup" aria-label="Result">
          {([['pass', 'Pass'], ['partial', 'Partial'], ['fail', 'Fail'], ['cancelled', 'Cancelled']] as const).map(([k, l]) => (
            <button type="button" role="radio" aria-checked={f.result === k} key={k} className={f.result === k ? 'on' : ''} onClick={() => setF({ ...f, result: k })}>{l}</button>
          ))}
        </div>
        <div className="fg">
          <Field label="Date"><input type="date" required max={today()} value={f.inspectedOn} onChange={(e) => setF({ ...f, inspectedOn: e.target.value })} /></Field>
          <Field label="Inspector"><input maxLength={120} value={f.inspectorName} onChange={(e) => setF({ ...f, inspectorName: e.target.value })} /></Field>
          <Field label="Notes" full><textarea rows={2} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </div>
        {needsFix && (
          <div className="stack">
            <b>Corrections</b>
            {corrections.map((c, n) => (
              <div key={n} className="tools"><input className="grow" maxLength={500} value={c} placeholder={`Correction ${n + 1}`} aria-label={`Correction ${n + 1}`}
                onChange={(e) => setCorrections(corrections.map((x, k) => (k === n ? e.target.value : x)))} />
                {corrections.length > 1 && <button type="button" className="btn sm ghost" aria-label="Remove correction" onClick={() => setCorrections(corrections.filter((_, k) => k !== n))}><Icon n="x" /></button>}</div>
            ))}
            <button type="button" className="lnk" onClick={() => setCorrections([...corrections, ''])}>+ Add another correction</button>
          </div>
        )}
        {err && <div className="err" role="alert">{err}</div>}
        <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>Save result</button></div>
      </form>
    </Modal>
  );
}

function Attachments({ ins, canAdd, onChange }: { ins: Inspection; canAdd: boolean; onChange: (i: Inspection) => void }) {
  const { toast, me, can } = useApp();
  const [busy, setBusy] = useState(false);
  async function add(files: FileList | null, kind: 'photo' | 'report') {
    if (!files?.length) return;
    setBusy(true);
    try {
      let latest: Inspection | null = null;
      for (const file of Array.from(files)) {
        let preview: Blob | undefined;
        if (file.type.startsWith('image/')) preview = await preparePhoto(file).then((p) => p.preview).catch(() => undefined);
        latest = (await api.attachInspectionFile(ins.id, crypto.randomUUID(), kind, file, preview)).inspection;
      }
      if (latest) onChange(latest);
      toast(files.length > 1 ? `${files.length} files attached` : 'Attached');
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not attach. Attachments need signal.'); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    try { onChange((await api.deleteInspectionFile(id)).inspection); toast('Attachment removed'); } catch (e) { toast(errMsg(e)); }
  }
  return (
    <div className="stack">
      <div className="hd"><h3 className="h2">Photos and reports</h3><span className="sp" />
        {canAdd && <>
          <label className={`btn sm ${busy ? 'dis' : ''}`}><Icon n="camera" />Photo<input className="vh" type="file" accept="image/*" multiple disabled={busy} onChange={(e) => { void add(e.target.files, 'photo'); e.target.value = ''; }} /></label>
          <label className={`btn sm ${busy ? 'dis' : ''}`}><Icon n="paperclip" />Report<input className="vh" type="file" accept="application/pdf,image/*" disabled={busy} onChange={(e) => { void add(e.target.files, 'report'); e.target.value = ''; }} /></label>
        </>}
      </div>
      {!ins.files.length && <div className="mute small">Attach the inspection card, correction notice or photos of the work.</div>}
      <div className="att">
        {ins.files.map((f) => (
          <div key={f.id} className="att-i">
            <a href={f.url} target="_blank" rel="noreferrer" className="att-a">
              {f.previewUrl ? <img src={f.previewUrl} alt={f.fileName} /> : <span className="att-doc"><Icon n="doc" /></span>}
              <span className="small"><b>{f.kind === 'report' ? 'Report' : 'Photo'}</b> · {f.fileName}<br /><span className="mute">{fmtBytes(f.bytes)} · {f.createdBy.name}</span></span>
            </a>
            {canAdd && (f.createdBy.id === me?.user.id || can('inspection.manage')) && <button className="btn sm ghost" aria-label={`Remove ${f.fileName}`} onClick={() => void remove(f.id)}><Icon n="trash" /></button>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Choose a free starting template or one of the company's own, preview it, and add it to the project. */
function TemplatePicker({ project, onClose, onApplied }: { project: Project; onClose: () => void; onApplied: (r: { inspections: Inspection[] }) => void }) {
  const { toast } = useApp();
  const t = useCached('insp:templates', () => api.inspectionTemplates(), []);
  const [sel, setSel] = useState<InspectionTemplate | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<InspectionTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = (x: InspectionTemplate) => { setSel(x); setIds(x.items.map(() => crypto.randomUUID())); };
  async function apply() {
    if (!sel) return;
    setBusy(true);
    try { const r = await api.applyTemplate(project.id, sel.id, ids); toast(`Added ${r.added} inspections from "${sel.name}"`); onApplied(r); }
    catch (e) { toast(errMsg(e)); setBusy(false); }
  }
  async function removeTemplate(x: InspectionTemplate) {
    try { await api.deleteTemplate(x.id); setSel(null); void t.reload(); toast(`Template "${x.name}" removed`); } catch (e) { toast(errMsg(e)); }
  }
  const groups = useMemo(() => {
    const g = new Map<string, InspectionTemplate[]>();
    if (t.data?.company.length) g.set('Your company', t.data.company);
    for (const s of t.data?.starter ?? []) g.set(`Starting templates · ${s.group}`, [...(g.get(`Starting templates · ${s.group}`) ?? []), s]);
    return [...g];
  }, [t.data]);
  if (editing) return <TemplateEditor template={editing} onClose={() => setEditing(null)} onSaved={(x) => { setEditing(null); void t.reload().then(() => pick(x)); }} />;
  return (
    <Modal title="Add inspections from a template" onClose={onClose} wide>
      <div className="tpl">
        <div className="tpl-list">
          {groups.map(([g, list]) => (
            <div key={g}><div className="tpl-g">{g}</div>
              {list.map((x) => <button key={x.id} className={`row pick ${sel?.id === x.id ? 'on' : ''}`} onClick={() => pick(x)}><span className="grow"><span className="t">{x.name}</span><span className="small mute">{x.items.length} inspections</span></span></button>)}
            </div>
          ))}
        </div>
        <div className="tpl-prev">
          {!sel ? <div className="mute">Pick a template to see its inspections. You can change everything after adding it.</div> : (
            <>
              <div className="hd"><h3 className="h2 grow">{sel.name}</h3>
                {sel.source === 'company'
                  ? <><button className="btn sm" onClick={() => setEditing(sel)}><Icon n="edit" />Edit</button><button className="btn sm ghost" aria-label="Remove template" onClick={() => void removeTemplate(sel)}><Icon n="trash" /></button></>
                  : <button className="btn sm" onClick={() => setEditing({ ...sel, id: '', name: `${sel.name} (our version)`, source: 'company' })}><Icon n="edit" />Customize</button>}
              </div>
              {sel.description && <p className="mute small">{sel.description}</p>}
              <ol className="tpl-items">{sel.items.map((it, n) => <li key={n}>{it.name}{it.kind !== 'required' && <span className={`chip sm-chip ${KIND_CHIP[it.kind]}`}>{INSPECTION_KIND_LABEL[it.kind]}</span>}{it.notes && <div className="small mute">{it.notes}</div>}</li>)}</ol>
              {sel.source === 'starter' && <p className="mute small">Starting templates are general. Check required inspections with the local building department.</p>}
            </>
          )}
        </div>
      </div>
      <div className="acts"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={!sel || busy} onClick={() => void apply()}>Add {sel ? sel.items.length : ''} inspections</button></div>
    </Modal>
  );
}

/** Create or edit a company template: rename, add, remove, reorder and set the type of each item. */
function TemplateEditor({ template, onClose, onSaved }: { template: InspectionTemplate; onClose: () => void; onSaved: (t: InspectionTemplate) => void }) {
  const isNew = !template.id;
  const [id] = useState(() => template.id || crypto.randomUUID());
  const [name, setName] = useState(template.name);
  const [description, setDescription] = useState(template.description);
  const [items, setItems] = useState<InspectionTemplateItem[]>(template.items.map((x) => ({ ...x })));
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const upd = (n: number, patch: Partial<InspectionTemplateItem>) => setItems(items.map((x, k) => (k === n ? { ...x, ...patch } : x)));
  const mv = (n: number, d: number) => { const a = [...items]; const j = n + d; if (j < 0 || j >= a.length) return; [a[n], a[j]] = [a[j]!, a[n]!]; setItems(a); };
  async function save() {
    setBusy(true); setErr(null);
    const clean = items.map((x) => ({ ...x, name: x.name.trim() })).filter((x) => x.name);
    try {
      const r = isNew ? await api.createTemplate({ id, name, description, items: clean }) : await api.updateTemplate(id, { name, description, items: clean, version: template.version });
      onSaved(r.template);
    } catch (e) { setErr(errMsg(e)); setBusy(false); }
  }
  return (
    <Modal title={isNew ? 'New company template' : `Edit "${template.name}"`} onClose={onClose} wide>
      <div className="stack">
        <div className="fg">
          <Field label="Template name" full><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description" full><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>
        <div className="tpl-edit">
          {items.map((it, n) => (
            <div key={n} className="tools">
              <span className="num">{n + 1}</span>
              <input className="grow" maxLength={140} value={it.name} aria-label={`Inspection ${n + 1}`} onChange={(e) => upd(n, { name: e.target.value })} />
              <select value={it.kind} aria-label={`Type of inspection ${n + 1}`} onChange={(e) => upd(n, { kind: e.target.value as InspectionKind })}>{INSPECTION_KINDS.map((k) => <option key={k} value={k}>{INSPECTION_KIND_LABEL[k]}</option>)}</select>
              <button className="btn sm ghost" aria-label="Move up" disabled={n === 0} onClick={() => mv(n, -1)}><Icon n="back" className="up" /></button>
              <button className="btn sm ghost" aria-label="Move down" disabled={n === items.length - 1} onClick={() => mv(n, 1)}><Icon n="back" className="down" /></button>
              <button className="btn sm ghost" aria-label="Remove" onClick={() => setItems(items.filter((_, k) => k !== n))}><Icon n="x" /></button>
            </div>
          ))}
          <button className="lnk" onClick={() => setItems([...items, { name: '', kind: 'required' }])}>+ Add inspection</button>
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="acts"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !name.trim() || !items.some((x) => x.name.trim())} onClick={() => void save()}>Save template</button></div>
      </div>
    </Modal>
  );
}

function SaveTemplate({ project, onClose }: { project: Project; onClose: () => void }) {
  const { toast } = useApp();
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState(`${project.type} checklist`);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try { await api.saveAsTemplate(project.id, { id, name, description: `Saved from ${project.name}` }); toast(`Saved "${name}" as a company template`); onClose(); }
    catch (x) { toast(errMsg(x)); setBusy(false); }
  }
  return (
    <Modal title="Save as a company template" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <p className="mute">Saves this project's inspection list, in this order, so you can reuse it on the next job.</p>
        <Field label="Template name"><input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} data-autofocus /></Field>
        <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>Save template</button></div>
      </form>
    </Modal>
  );
}
