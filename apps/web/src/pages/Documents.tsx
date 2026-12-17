import { useState, type FormEvent } from 'react';
import { DOC_CATEGORIES, type Project, type ProjectDocument } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { Confirm, Empty, Field, fmtBytes, fmtYmd, Icon, Modal } from '../components/ui';
import { useApp, useCached } from '../state';

/** Basic project documentation: plans, permits, contracts, selections. Office uploads; everyone on the project can open. */
export function DocumentsSection({ project }: { project: Project }) {
  const { can, toast, offline } = useApp();
  const list = useCached(`docs:${project.id}`, () => api.documents(project.id), [project.id]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ProjectDocument | null>(null);
  const docs = list.data?.documents ?? [];
  const groups = DOC_CATEGORIES.map((c) => [c, docs.filter((d) => d.category === c)] as const).filter(([, ds]) => ds.length);

  async function remove(d: ProjectDocument) {
    setRemoving(null);
    try {
      await api.deleteDocument(d.id); void list.reload();
      toast('Document removed', { label: 'Undo', run: () => void api.restoreDocument(d.id).then(() => list.reload()) });
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not remove'); }
  }

  return (
    <section className="stack">
      {can('doc.manage') && project.status !== 'archived' && <div className="tools"><button className="btn pri" onClick={() => setAdding(true)}><Icon n="upload" />Upload document</button></div>}
      {list.stale && <div className="note">{offline ? 'Offline: the list is from your last visit. Opening a document needs signal.' : list.error}</div>}
      {groups.map(([cat, ds]) => (
        <div key={cat} className="card flush">
          <div className="sumrow"><b>{cat}</b><span className="mute small">{ds.length}</span></div>
          <div className="list">
            {ds.map((d) => (
              <div key={d.id} className="row rec">
                <span className="ty">{d.previewUrl ? <img className="ty-img" src={d.previewUrl} alt="" /> : <Icon n="doc" />}</span>
                <a className="grow lnk-row" href={d.url} target="_blank" rel="noreferrer">
                  <span className="t">{d.title}</span>
                  <span className="small mute">{d.fileName} · {fmtBytes(d.bytes)} · {d.createdBy.name} · {fmtYmd(d.createdAt.slice(0, 10))}</span>
                </a>
                <a className="btn sm" href={d.url} target="_blank" rel="noreferrer">Open</a>
                {can('doc.manage') && <button className="btn sm ghost" aria-label={`Remove ${d.title}`} onClick={() => setRemoving(d)}><Icon n="trash" /></button>}
              </div>
            ))}
          </div>
        </div>
      ))}
      {list.data && !docs.length && <Empty icon="doc" title="No documents yet">{can('doc.manage') ? 'Upload plans, permits, contracts and selections so the crew always has the current set.' : 'The office adds plans, permits and contracts here.'}</Empty>}
      {adding && <UploadDoc project={project} onClose={() => setAdding(false)} onDone={() => void list.reload()} />}
      {removing && <Confirm title={`Remove "${removing.title}"?`} action="Remove" danger onYes={() => void remove(removing)} onClose={() => setRemoving(null)}>It leaves the list. The file is kept and you can undo right after.</Confirm>}
    </section>
  );
}

function UploadDoc({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [id] = useState(() => crypto.randomUUID()); // retrying the same upload never duplicates it
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('Plans');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) { setErr('Choose a file'); return; }
    setBusy(true); setErr(null);
    try { await api.uploadDocument(project.id, id, file, title.trim() || file.name.replace(/\.[^.]+$/, ''), category); toast('Document uploaded'); onDone(); onClose(); }
    catch (x) { setErr(x instanceof ApiError ? x.message : 'Upload failed'); } finally { setBusy(false); }
  }
  return (
    <Modal title="Upload document" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <div className="fg">
          <Field label="File (PDF or image, up to 50 MB)" full><input type="file" accept="application/pdf,image/*" required onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, '')); }} data-autofocus /></Field>
          <Field label="Title" full><input maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Permit set rev B" /></Field>
          <Field label="Category" full><select value={category} onChange={(e) => setCategory(e.target.value)}>{DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        </div>
        <div className="mute small">Documents need signal to upload. To {project.name}.</div>
        {err && <div className="err">{err}</div>}
        <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</button></div>
      </form>
    </Modal>
  );
}
