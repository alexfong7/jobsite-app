import { useEffect, useState } from 'react';
import { PAYMENT_METHODS, PHOTO_TAGS, RECEIPT_CATEGORIES, type Project } from '@jobsite/shared';
import { preparePhoto } from '../offline/image';
import { queue, useApp } from '../state';
import { Field, Icon, Modal, parseMoney, today } from './ui';

const LAST_TAG = 'jobsite.lastTag';
const LAST_CAT = 'jobsite.lastReceiptCategory';

type P = Pick<Project, 'id' | 'name' | 'status'>;

/** Hidden file input wrapped in a label: one tap opens the camera on a phone, the file picker on a computer. */
function PickFiles({ className, label, icon = 'camera', multiple = true, onFiles }: { className: string; label: string; icon?: string; multiple?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <label className={className}>
      <Icon n={icon} />{label}
      <input type="file" accept="image/*" capture="environment" multiple={multiple} className="vh"
        onChange={(e) => { const f = [...(e.target.files || [])]; e.target.value = ''; if (f.length) onFiles(f); }} />
    </label>
  );
}

function usePreviews(files: File[]) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const u = files.slice(0, 12).map((f) => URL.createObjectURL(f));
    setUrls(u);
    return () => u.forEach((x) => URL.revokeObjectURL(x));
  }, [files]);
  return urls;
}

/** Prepare each file and seal it into the device outbox. Returns names that could not be read. */
async function saveAll(files: File[], kind: 'photo' | 'receipt', projectId: string | null, meta: (p: Awaited<ReturnType<typeof preparePhoto>>) => Record<string, unknown>, onStep: (n: number) => void) {
  void navigator.storage?.persist?.(); // ask the browser not to evict waiting captures under storage pressure
  const bad: string[] = [];
  let n = 0;
  for (const f of files) {
    onStep(++n);
    try {
      const p = await preparePhoto(f);
      await queue.enqueue(
        { id: crypto.randomUUID(), kind, projectId, createdAt: new Date().toISOString(), bytes: p.original.size },
        { meta: { ...meta(p), sha256: p.sha256, takenAt: p.takenAt }, original: p.original, preview: p.preview, thumb: p.thumb },
      );
    } catch (e) {
      console.warn('Could not save capture', f.name, e);
      bad.push(f.name);
    }
  }
  return bad;
}

function savedMessage(total: number, bad: string[], noun: string) {
  const ok = total - bad.length;
  const plural = (k: number) => `${k} ${noun}${k === 1 ? '' : 's'}`;
  if (!ok) return bad.length === 1 ? `Could not read ${bad[0]}. Is it a photo?` : `Could not read those ${bad.length} files. Are they photos?`;
  return (navigator.onLine ? `${plural(ok)} saved. Uploading…` : `${plural(ok)} saved on this phone. They upload when you have signal.`)
    + (bad.length ? ` ${bad.length} could not be read.` : '');
}

// ---------------- Site photos ----------------

export function CaptureButton({ project, className = 'btn pri', label = 'Add photos' }: { project: P; className?: string; label?: string }) {
  const [files, setFiles] = useState<File[] | null>(null);
  const { can } = useApp();
  if (!can('photo.add') || project.status === 'archived') return null;
  return (
    <>
      <PickFiles className={className} label={label} onFiles={setFiles} />
      {files && <PhotoSaveModal files={files} project={project} onClose={() => setFiles(null)} />}
    </>
  );
}

function PhotoSaveModal({ files, project, onClose }: { files: File[]; project: P; onClose: () => void }) {
  const { toast } = useApp();
  const [tag, setTag] = useState(() => localStorage.getItem(LAST_TAG) || 'Other');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(0);
  const previews = usePreviews(files);
  async function save() {
    localStorage.setItem(LAST_TAG, tag);
    const bad = await saveAll(files, 'photo', project.id, (p) => ({ caption: caption.trim(), tag, width: p.width, height: p.height }), setBusy);
    toast(savedMessage(files.length, bad, 'photo'));
    onClose();
  }
  return (
    <Modal title={`Add ${files.length} photo${files.length > 1 ? 's' : ''}`} onClose={onClose}>
      <div className="mute small">To {project.name}</div>
      <div className="ph sm">{previews.map((u) => <div className="thumb" key={u}><img src={u} alt="" /></div>)}</div>
      <div className="fg">
        <Field label="Tag"><select value={tag} onChange={(e) => setTag(e.target.value)}>{PHOTO_TAGS.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Caption (optional)"><input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={500} placeholder="What does this show?" /></Field>
      </div>
      <div className="acts">
        <button className="btn" onClick={onClose} disabled={busy > 0}>Cancel</button>
        <button className="btn pri" onClick={save} disabled={busy > 0} data-autofocus>{busy ? `Saving ${busy} of ${files.length}…` : 'Save'}</button>
      </div>
    </Modal>
  );
}

// ---------------- Receipts ----------------

export function ReceiptButton({ projects, projectId = null, className = 'btn pri', label = 'Add receipt' }: { projects: P[]; projectId?: string | null; className?: string; label?: string }) {
  const [files, setFiles] = useState<File[] | null>(null);
  const { can } = useApp();
  if (!can('receipt.add')) return null;
  return (
    <>
      <PickFiles className={className} label={label} icon="receipt" multiple={false} onFiles={setFiles} />
      {files && <ReceiptSaveModal files={files} projects={projects} projectId={projectId} onClose={() => setFiles(null)} />}
    </>
  );
}

/** Quick details at the counter. All optional: the office completes them at review. */
function ReceiptSaveModal({ files, projects, projectId, onClose }: { files: File[]; projects: P[]; projectId: string | null; onClose: () => void }) {
  const { toast } = useApp();
  const open = projects.filter((p) => p.status !== 'archived');
  const [f, setF] = useState({ projectId: projectId ?? '', vendor: '', amount: '', receiptDate: today(), category: localStorage.getItem(LAST_CAT) || 'Materials', paymentMethod: 'Company card', notes: '' });
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const previews = usePreviews(files);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function save() {
    const amountCents = parseMoney(f.amount);
    if (Number.isNaN(amountCents)) { setErr('Enter the total like 184.37, or leave it blank.'); return; }
    localStorage.setItem(LAST_CAT, f.category);
    const bad = await saveAll(files, 'receipt', f.projectId || null, () => ({
      projectId: f.projectId || null, vendor: f.vendor.trim(), amountCents, receiptDate: f.receiptDate || null,
      category: f.category, paymentMethod: f.paymentMethod, notes: f.notes.trim(),
    }), setBusy);
    toast(savedMessage(files.length, bad, 'receipt'));
    onClose();
  }
  return (
    <Modal title="Save receipt" onClose={onClose}>
      <div className="ph sm">{previews.map((u) => <div className="thumb" key={u}><img src={u} alt="" /></div>)}</div>
      <div className="fg">
        <Field label="Project" full>
          <select value={f.projectId} onChange={set('projectId')}><option value="">General / overhead</option>{open.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>
        <Field label="Store or vendor"><input value={f.vendor} onChange={set('vendor')} maxLength={140} placeholder="e.g. Valley Lumber" /></Field>
        <Field label="Total"><input value={f.amount} onChange={set('amount')} inputMode="decimal" placeholder="0.00" /></Field>
        <Field label="Date"><input type="date" value={f.receiptDate} onChange={set('receiptDate')} /></Field>
        <Field label="Category"><select value={f.category} onChange={set('category')}>{RECEIPT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Paid with"><select value={f.paymentMethod} onChange={set('paymentMethod')}>{PAYMENT_METHODS.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Note (optional)"><input value={f.notes} onChange={set('notes')} maxLength={1000} placeholder="What was it for?" /></Field>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="mute small">Only the picture is needed now. The office can fill in the rest when they review it.</div>
      <div className="acts">
        <button className="btn" onClick={onClose} disabled={busy > 0}>Cancel</button>
        <button className="btn pri" onClick={save} disabled={busy > 0} data-autofocus>{busy ? 'Saving…' : 'Save receipt'}</button>
      </div>
    </Modal>
  );
}

// ---------------- From the tab bar ----------------

/** The big camera button: a site photo for a project, or a receipt. */
export function CaptureSheet({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const { can } = useApp();
  const open = projects.filter((p) => p.status !== 'archived');
  return (
    <Modal title="Capture" onClose={onClose}>
      {can('receipt.add') && <ReceiptButton projects={projects} className="btn pri" label="Receipt" />}
      {can('photo.add') && (
        <>
          <div className="day">Site photo for…</div>
          <div className="list">
            {open.map((p) => <CaptureButton key={p.id} project={p} className="row pick" label={p.name} />)}
            {!open.length && <div className="empty">No current projects yet.</div>}
          </div>
        </>
      )}
    </Modal>
  );
}
