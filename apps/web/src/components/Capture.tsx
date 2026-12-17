import { useEffect, useState } from 'react';
import { PHOTO_TAGS, type Project } from '@jobsite/shared';
import { preparePhoto } from '../offline/image';
import { queue, useApp } from '../state';
import { Field, Icon, Modal } from './ui';

const LAST_TAG = 'jobsite.lastTag';

/**
 * Camera button for one project. The <label> wraps the file input so a single tap opens the
 * camera on a phone (capture="environment") or the file picker on a computer.
 */
export function CaptureButton({ project, className = 'btn pri', label = 'Add photos' }: { project: Pick<Project, 'id' | 'name' | 'status'>; className?: string; label?: string }) {
  const [files, setFiles] = useState<File[] | null>(null);
  const { can } = useApp();
  if (!can('photo.add') || project.status === 'archived') return null;
  return (
    <>
      <label className={className}>
        <Icon n="camera" />{label}
        <input type="file" accept="image/*" capture="environment" multiple className="vh"
          onChange={(e) => { const f = [...(e.target.files || [])]; e.target.value = ''; if (f.length) setFiles(f); }} />
      </label>
      {files && <SaveModal files={files} project={project} onClose={() => setFiles(null)} />}
    </>
  );
}

function SaveModal({ files, project, onClose }: { files: File[]; project: Pick<Project, 'id' | 'name'>; onClose: () => void }) {
  const { me, toast } = useApp();
  const [tag, setTag] = useState(() => localStorage.getItem(LAST_TAG) || 'Other');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(0);
  const [previews, setPreviews] = useState<string[]>([]);
  useEffect(() => {
    const urls = files.slice(0, 12).map((f) => URL.createObjectURL(f));
    setPreviews(urls);
    return () => urls.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);

  async function save() {
    if (!me) return;
    localStorage.setItem(LAST_TAG, tag);
    // Ask the browser not to evict queued photos under storage pressure.
    void navigator.storage?.persist?.();
    let n = 0; const bad: string[] = [];
    for (const f of files) {
      setBusy(++n);
      try {
        const p = await preparePhoto(f);
        await queue.enqueue({
          id: crypto.randomUUID(), kind: 'photo', companyId: me.company.id, userId: me.user.id, projectId: project.id,
          image: p.image, thumb: p.thumb, createdAt: new Date().toISOString(),
          meta: { caption: caption.trim(), tag, takenAt: p.takenAt, sha256: p.sha256, width: p.width, height: p.height },
        });
      } catch (e) {
        console.warn('Could not prepare photo', f.name, e);
        bad.push(f.name);
      }
    }
    const ok = files.length - bad.length;
    const plural = (k: number) => `${k} photo${k === 1 ? '' : 's'}`;
    if (!ok) toast(bad.length === 1 ? `Could not read ${bad[0]}. Is it a photo?` : `Could not read those ${bad.length} files. Are they photos?`);
    else toast((navigator.onLine ? `${plural(ok)} saved. Uploading…` : `${plural(ok)} saved on this phone. They upload when you have signal.`)
      + (bad.length ? ` ${bad.length} could not be read.` : ''));
    onClose();
  }

  return (
    <Modal title={`Add ${files.length} photo${files.length > 1 ? 's' : ''}`} onClose={onClose}>
      <div className="mute small">To {project.name}</div>
      <div className="ph sm">{previews.map((u) => <div className="thumb" key={u}><img src={u} alt="" /></div>)}</div>
      <div className="fg">
        <Field label="Tag">
          <select value={tag} onChange={(e) => setTag(e.target.value)}>{PHOTO_TAGS.map((t) => <option key={t}>{t}</option>)}</select>
        </Field>
        <Field label="Caption (optional)"><input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={500} placeholder="What does this show?" /></Field>
      </div>
      <div className="acts">
        <button className="btn" onClick={onClose} disabled={busy > 0}>Cancel</button>
        <button className="btn pri" onClick={save} disabled={busy > 0} data-autofocus>{busy ? `Saving ${busy} of ${files.length}…` : 'Save'}</button>
      </div>
    </Modal>
  );
}

/** From the tab bar: choose a project first, then the camera opens. */
export function CapturePicker({ projects, onClose }: { projects: Project[]; onClose: () => void }) {
  const open = projects.filter((p) => p.status !== 'archived');
  return (
    <Modal title="Add photos to…" onClose={onClose}>
      <div className="list">
        {open.map((p) => <CaptureButton key={p.id} project={p} className="row pick" label={p.name} />)}
        {!open.length && <div className="empty">No current projects yet.</div>}
      </div>
    </Modal>
  );
}
