import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { companyTerms, PHOTO_TAGS, type Photo, type Project } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { CaptureButton } from '../components/Capture';
import { Empty, Field, fmtBytes, fmtDate, fmtWhen, Icon, Modal } from '../components/ui';
import { PendingThumb } from '../components/Pending';
import { DocumentsSection } from './Documents';
import { InspectionsSection } from './Inspections';
import { ExportProject } from './Storage';
import { ReceiptsList } from './Receipts';
import { ProjectSchedule } from './Schedule';
import { useApp, useCached, useQueue } from '../state';
import { colorFor, ProjectForm } from './Projects';

export function ProjectPage() {
  const { id = '' } = useParams();
  const { can, toast, me } = useApp();
  const [sp, setSp] = useSearchParams();
  type Tab = 'photos' | 'docs' | 'receipts' | 'schedule' | 'inspections';
  const tab = (['photos', 'docs', 'receipts', 'schedule', 'inspections'].includes(sp.get('tab') ?? '') ? sp.get('tab') : 'photos') as Tab;
  const setTab = (t: Tab) => setSp(t === 'photos' ? {} : { tab: t }, { replace: true });
  const [exporting, setExporting] = useState(false);
  const proj = useCached(`project:${id}`, () => api.project(id), [id]);
  const p = proj.data?.project;
  const [editing, setEditing] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);

  if (!p) return proj.error ? <Empty icon="alert" title="Project not available">{proj.error} <Link to="/projects">Back to projects</Link></Empty> : <div className="mute">Loading…</div>;

  async function toggleArchive() {
    try {
      const r = p!.status === 'archived' ? await api.restoreProject(p!.id) : await api.archiveProject(p!.id);
      proj.setData(r); setConfirmArchive(false);
      toast(r.project.status === 'archived' ? 'Archived. Everything is kept and searchable under Archived.' : 'Project restored');
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not change status'); }
  }

  return (
    <>
      <Link to="/projects" className="lnk back"><Icon n="back" />Projects</Link>
      <div className="phead">
        <div className="grow">
          <div className="chips"><span className="chip c-n">{p.type}</span><span className={`chip ${p.status === 'archived' ? 'c-n' : p.status === 'pre' ? 'c-sub' : 'c-ok'}`}>{p.status === 'archived' ? 'Archived' : p.status === 'pre' ? 'Pre-construction' : 'Active'}</span></div>
          <h1 className="h1"><span className="dot" style={{ background: colorFor(p.id) }} />{p.name}</h1>
          <div className="mute">{[p.address, p.client && `${companyTerms(me?.company.kind ?? '').clientShort}: ${p.client}`, p.startDate && `Started ${fmtDate(p.startDate)}`, p.phase].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="tools">
          <CaptureButton project={p} />
          {can('project.edit') && p.status !== 'archived' && <button className="btn" onClick={() => setEditing(true)}><Icon n="edit" />Edit</button>}
          {can('project.export') && <button className="btn" onClick={() => setExporting(true)}><Icon n="download" />Export</button>}
          {can('project.archive') && <button className="btn" onClick={() => setConfirmArchive(true)}><Icon n={p.status === 'archived' ? 'restore' : 'archive'} />{p.status === 'archived' ? 'Restore' : 'Archive'}</button>}
        </div>
      </div>
      {proj.stale && <div className="note">Offline: project details from your last visit.</div>}
      <div className="seg" role="tablist">
        {([['photos', 'Photos'], ['inspections', 'Inspections'], ['docs', 'Documents'], ['receipts', 'Receipts'], ['schedule', 'Schedule']] as const)
          .filter(([k]) => (k === 'docs' ? can('doc.view') : k === 'receipts' ? can('receipt.view.own') : k === 'schedule' ? can('schedule.view') : k === 'inspections' ? can('inspection.view') : true))
          .map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'photos' && <PhotoSection project={p} onCountChange={() => void proj.reload()} />}
      {tab === 'docs' && <DocumentsSection project={p} />}
      {tab === 'receipts' && <ReceiptsList fixedProject={p} />}
      {tab === 'schedule' && <ProjectSchedule project={p} />}
      {tab === 'inspections' && <InspectionsSection project={p} openId={sp.get('i')} />}
      {exporting && <ExportProject project={p} onClose={() => setExporting(false)} />}
      {editing && <ProjectForm project={p} onClose={() => setEditing(false)} onSaved={(np) => proj.setData({ project: np })} />}
      {confirmArchive && (
        <Modal title={p.status === 'archived' ? `Restore ${p.name}?` : `Archive ${p.name}?`} onClose={() => setConfirmArchive(false)}>
          <p>{p.status === 'archived' ? 'It moves back to current projects.' : 'It leaves current lists, and nothing new can be added. Every photo, receipt, document and schedule item is kept, and you can restore it any time.'}</p>
          <div className="acts"><button className="btn" onClick={() => setConfirmArchive(false)}>Cancel</button><button className="btn pri" onClick={() => void toggleArchive()} data-autofocus>{p.status === 'archived' ? 'Restore' : 'Archive'}</button></div>
        </Modal>
      )}
    </>
  );
}

function PhotoSection({ project, onCountChange }: { project: Project; onCountChange: () => void }) {
  const { offline } = useApp();
  const [q, setQ] = useState(''); const [tag, setTag] = useState('');
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<Photo | null>(null);
  const queueState = useQueue();
  const pending = useMemo(() => queueState.items.filter((i) => i.projectId === project.id), [queueState.items, project.id]);
  const pendingCount = pending.length;

  const load = useCallback(async (more = false) => {
    try {
      const r = await api.photos(project.id, q, tag, more && next ? next : '');
      setPhotos((cur) => (more && cur ? [...cur, ...r.photos] : r.photos)); setNext(r.nextBefore); setErr(null);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Could not load photos'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, q, tag, next]);

  useEffect(() => { const h = setTimeout(() => void load(false), q ? 250 : 0); return () => clearTimeout(h); }, [project.id, q, tag]); // eslint-disable-line react-hooks/exhaustive-deps
  // When queued photos finish uploading, show the server copies.
  const [lastPending, setLastPending] = useState(pendingCount);
  useEffect(() => { if (pendingCount < lastPending) { void load(false); onCountChange(); } setLastPending(pendingCount); }, [pendingCount]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="stack">
      <div className="tools">
        <h2 className="h2 grow">Photos <span className="mute">{project.photoCount}</span></h2>
        <label className="search"><Icon n="search" className="mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search captions, trade, who took it" aria-label="Search photos" /></label>
      </div>
      <div className="chips scroll">
        <button className={`fchip ${tag === '' ? 'on' : ''}`} onClick={() => setTag('')}>All</button>
        {PHOTO_TAGS.map((t) => <button key={t} className={`fchip ${tag === t ? 'on' : ''}`} onClick={() => setTag(tag === t ? '' : t)}>{t}</button>)}
      </div>
      {pending.length > 0 && (
        <>
          <div className="day">On this device · {pending.length} not uploaded yet</div>
          <div className="ph">{pending.map((it) => <PendingThumb key={it.id} it={it} />)}</div>
        </>
      )}
      {err && !photos && <div className="note">{offline ? 'Offline: uploaded photos show when you have signal. New photos are saved on this phone.' : err}</div>}
      {photos && photos.length > 0 && <div className="ph">{photos.map((ph) => (
        <button key={ph.id} className="thumb" onClick={() => setView(ph)} aria-label={ph.caption || ph.tag}>
          <img src={ph.thumbUrl} alt="" loading="lazy" /><span className="lb">{ph.tag}</span>
        </button>
      ))}</div>}
      {photos && !photos.length && !pending.length && (
        <Empty icon="camera" title={q || tag ? 'No photos match' : 'No photos yet'}>{!q && !tag && <CaptureButton project={project} label="Take the first photo" />}</Empty>
      )}
      {next && <button className="btn" onClick={() => void load(true)}>Load more</button>}
      {view && <PhotoViewer photo={view} onClose={() => setView(null)} onChanged={(np) => { setPhotos((cur) => cur ? (np ? cur.map((x) => (x.id === np.id ? np : x)) : cur.filter((x) => x.id !== view.id)) : cur); onCountChange(); }} onRestored={() => void load(false)} />}
    </section>
  );
}

function PhotoViewer({ photo, onClose, onChanged, onRestored }: { photo: Photo; onClose: () => void; onChanged: (p: Photo | null) => void; onRestored: () => void }) {
  const { me, can, toast } = useApp();
  const mine = photo.createdBy.id === me?.user.id;
  const canEdit = mine ? can('photo.edit.own') : can('photo.edit.any');
  const canDelete = mine ? can('photo.delete.own') : can('photo.delete.any');
  const [caption, setCaption] = useState(photo.caption); const [tag, setTag] = useState(photo.tag);
  const dirty = caption !== photo.caption || tag !== photo.tag;
  async function save() {
    try { const r = await api.updatePhoto(photo.id, { caption, tag }); onChanged(r.photo); toast('Saved'); onClose(); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save'); }
  }
  async function remove() {
    try {
      await api.deletePhoto(photo.id); onChanged(null); onClose();
      toast('Photo removed', { label: 'Undo', run: () => void api.restorePhoto(photo.id).then(onRestored) });
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not remove'); }
  }
  return (
    <Modal title={photo.caption || photo.tag} onClose={onClose} wide>
      <div className="viewer"><img src={photo.url} alt={photo.caption || photo.tag} /></div>
      <div className="mute small">{photo.tag} · by {photo.createdBy.name} · {fmtWhen(photo.takenAt || photo.createdAt)}{photo.width ? ` · ${photo.width}×${photo.height}` : ''}</div>
      {canEdit ? (
        <div className="fg">
          <Field label="Caption"><input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={500} /></Field>
          <Field label="Tag"><select value={tag} onChange={(e) => setTag(e.target.value)}>{PHOTO_TAGS.map((t) => <option key={t}>{t}</option>)}</select></Field>
        </div>
      ) : photo.caption && <p>{photo.caption}</p>}
      <div className="acts spread">
        <div className="tools">
          <a className="btn" href={photo.originalUrl} title="The file exactly as the camera made it, including its location if the camera recorded one"><Icon n="download" />Original{photo.bytes ? ` (${fmtBytes(photo.bytes)})` : ''}</a>
          <a className="btn" href={api.shareCopyUrl(photo.id)} title="For sending outside the company: the location is removed"><Icon n="download" />Copy to share (no location)</a>
          {canDelete && <button className="btn" onClick={() => void remove()}><Icon n="trash" />Remove</button>}
        </div>
        {canEdit && <button className="btn pri" disabled={!dirty} onClick={() => void save()}>Save changes</button>}
      </div>
    </Modal>
  );
}
