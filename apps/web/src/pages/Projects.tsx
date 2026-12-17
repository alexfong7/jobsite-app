import { type ReactNode, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BRAND, companyTerms, PROJECT_TYPES, type Project } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { CaptureButton } from '../components/Capture';
import { addDays, Empty, Field, fmtDay, fmtWhen, Icon, Modal, money, today } from '../components/ui';
import { useApp, useCached, useQueue } from '../state';

const COLORS = [BRAND.colors.accent, '#2563eb', '#0d9488', '#8b5cf6', '#db2777', '#ca8a04', '#0891b2', '#16a34a'];
export const colorFor = (id: string) => COLORS[parseInt(id.slice(0, 2), 16) % COLORS.length]!;
const STATUS: Record<Project['status'], [string, string]> = { active: ['Active', 'c-ok'], pre: ['Pre-construction', 'c-sub'], archived: ['Archived', 'c-n'] };

export function ProjectCard({ p, waiting = 0 }: { p: Project; waiting?: number }) {
  return (
    <Link className="pcard" to={`/projects/${p.id}`}>
      <span className="band" style={{ background: p.status === 'archived' ? '#94a3b8' : colorFor(p.id) }} />
      <span className="t">{p.name}</span>
      <span className="small mute">{[p.client, p.type].filter(Boolean).join(' · ')}</span>
      <span className="meta">
        <span className={`chip ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span>
        <span><Icon n="camera" />{p.photoCount}</span>
        {waiting > 0 && <span className="wait-t"><Icon n="upload" />{waiting} waiting</span>}
        <span>{p.lastPhotoAt ? `Last photo ${fmtWhen(p.lastPhotoAt)}` : p.phase}</span>
      </span>
    </Link>
  );
}

export function Projects() {
  const { can, me } = useApp();
  const [status, setStatus] = useState<'current' | 'archived' | 'all'>('current');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const { data, stale, error } = useCached(`projects:${status}:${q}`, () => api.projects(status, q), [status, q]);
  const queue = useQueue();
  const waitingBy = (id: string) => queue.items.filter((i) => i.projectId === id).length;
  const filters = me?.role === 'field' ? [['current', 'Current']] : [['current', 'Current'], ['archived', 'Archived'], ['all', 'All']];
  return (
    <>
      <div className="tools"><h1 className="h1 grow">Projects</h1>{can('project.create') && <button className="btn pri" onClick={() => setCreating(true)}><Icon n="plus" />New project</button>}</div>
      <div className="tools">
        {filters.length > 1 && <div className="seg">{filters.map(([v, l]) => <button key={v} className={status === v ? 'on' : ''} onClick={() => setStatus(v as typeof status)}>{l}</button>)}</div>}
        <label className="search"><Icon n="search" className="mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, client, address" aria-label="Search projects" /></label>
      </div>
      {stale && <div className="note">Offline: showing the list from your last visit.</div>}
      {!data && error && <div className="err">{error}</div>}
      <div className="pgrid">{data?.projects.map((p) => <ProjectCard key={p.id} p={p} waiting={waitingBy(p.id)} />)}</div>
      {data && !data.projects.length && (
        <Empty icon="folder" title={q ? 'No projects match' : status === 'archived' ? 'No archived projects' : 'No projects yet'}>
          {can('project.create') && !q && status === 'current' && <button className="btn pri" onClick={() => setCreating(true)}><Icon n="plus" />Create your first project</button>}
        </Empty>
      )}
      {creating && <ProjectForm onClose={() => setCreating(false)} />}
    </>
  );
}

/** Create or edit. Only the name is required. */
export function ProjectForm({ project, onClose, onSaved }: { project?: Project; onClose: () => void; onSaved?: (p: Project) => void }) {
  const nav = useNavigate(); const { toast, me } = useApp();
  const [id] = useState(() => project?.id ?? crypto.randomUUID()); // stable across retries
  const [f, setF] = useState({ name: project?.name ?? '', address: project?.address ?? '', client: project?.client ?? '', type: project?.type ?? 'Remodel', status: project?.status === 'pre' ? 'pre' : 'active', startDate: project?.startDate ?? '', phase: project?.phase ?? '' });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const body = { ...f, startDate: f.startDate || null };
      if (project) {
        const r = await api.updateProject(project.id, { ...body, version: project.version });
        toast('Project saved'); onSaved?.(r.project); onClose();
      } else {
        const { phase: _phase, ...create } = body;
        const r = await api.createProject({ id, ...create });
        toast('Project created'); onClose(); nav(`/projects/${r.project.id}`);
      }
    } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not save'); } finally { setBusy(false); }
  }
  return (
    <Modal title={project ? 'Edit project' : 'New project'} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <div className="fg">
          <Field label="Project name" full><input id="p_name" required maxLength={140} value={f.name} onChange={set('name')} placeholder="e.g. Pine Street Remodel" data-autofocus /></Field>
          <Field label="Site address" full><input id="p_address" maxLength={240} value={f.address} onChange={set('address')} /></Field>
          <Field label={companyTerms(me?.company.kind ?? '').client}><input id="p_client" maxLength={140} value={f.client} onChange={set('client')} /></Field>
          <Field label="Type"><select id="p_type" value={f.type} onChange={set('type')}>{PROJECT_TYPES.map((t) => <option key={t}>{t}</option>)}</select></Field>
          <Field label="Status"><select id="p_status" value={f.status} onChange={set('status')}><option value="active">Active</option><option value="pre">Pre-construction</option></select></Field>
          <Field label="Start date"><input id="p_start" type="date" value={f.startDate} onChange={set('startDate')} /></Field>
          {project && <Field label="Current phase" full><input id="p_phase" maxLength={80} value={f.phase} onChange={set('phase')} placeholder="e.g. Framing & rough-ins" /></Field>}
        </div>
        {err && <div className="err" role="alert">{err}</div>}
        <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>{project ? 'Save' : 'Create project'}</button></div>
      </form>
    </Modal>
  );
}

export function Home() {
  const { me, can } = useApp();
  const { data, stale } = useCached('projects:current:', () => api.projects('current'), []);
  const queue = useQueue();
  const projects = data?.projects ?? [];
  const weekData = useCached('home:week', () => can('schedule.view') ? api.schedule({ from: today(), to: addDays(today(), 6) }) : Promise.resolve({ items: [], inspections: [] }), [me?.user.id]).data;
  const week = weekData?.items ?? [];
  const weekInspections = weekData?.inspections ?? [];
  type Row = { key: string; date: string; node: ReactNode };
  const rows: Row[] = [
    ...week.map((it) => ({ key: it.id, date: it.startDate < today() ? today() : it.startDate, node: (
      <Link key={it.id} to="/schedule" className="row rec">
        <span className="dot" style={{ background: colorFor(it.projectId) }} />
        <span className="grow"><span className="t">{it.title}</span><span className="small mute">{it.projectName} · {it.startDate <= today() ? 'today' : fmtDay(it.startDate)}{it.endDate !== it.startDate ? ` to ${fmtDay(it.endDate)}` : ''}{it.crew ? ` · ${it.crew}` : ''}</span></span>
        {it.assignee?.id === me?.user.id && <span className="chip c-sub">You</span>}
      </Link>) })),
    ...weekInspections.map((i) => ({ key: i.id, date: i.date, node: (
      <Link key={i.id} to={`/projects/${i.projectId}?tab=inspections&i=${i.id}`} className="row rec">
        <span className="dot sq" style={{ background: colorFor(i.projectId) }} />
        <span className="grow"><span className="t">{i.reinspection ? 'Reinspection: ' : ''}{i.name}</span><span className="small mute">{i.projectName} · {i.date === today() ? 'today' : fmtDay(i.date)}{i.window ? ` · ${i.window}` : ''}{i.responsible ? ` · ${i.responsible.name}` : ''}</span></span>
        <span className={`chip ${i.status === 'passed' ? 'c-ok' : 'c-warn'}`}>{i.status === 'passed' ? 'Passed' : 'Inspection'}</span>
      </Link>) })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const toReview = useCached('home:review', () => can('receipt.review') ? api.receipts({ status: 'needs_review' }) : Promise.resolve({ receipts: [] }), [me?.user.id]).data?.receipts.length;
  const overdue = useCached('home:overdue', () => can('invoice.view') ? api.invoices({ status: 'overdue' }) : Promise.resolve({ invoices: [] }), [me?.user.id]).data?.invoices;
  const hour = new Date().getHours();
  return (
    <>
      <div>
        <h1 className="h1">{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, {me?.user.name.split(' ')[0]}</h1>
        <div className="mute">{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} · {projects.filter((p) => p.status === 'active').length} active projects</div>
      </div>
      {stale && <div className="note">Offline: showing projects from your last visit. New photos are saved on this phone.</div>}
      <div className="kpis">
        <div className="kpi"><span className="v">{projects.filter((p) => p.status === 'active').length}</span><span className="l">Active projects</span></div>
        {can('receipt.review')
          ? <Link className="kpi" to="/receipts"><span className="v">{toReview ?? '–'}</span><span className="l">Receipts to review</span></Link>
          : <div className="kpi"><span className="v">{projects.reduce((a, p) => a + p.photoCount, 0)}</span><span className="l">Photos on file</span></div>}
        {can('invoice.view')
          ? <Link className={`kpi ${overdue?.length ? 'warn' : ''}`} to="/invoices"><span className="v">{overdue ? money(overdue.reduce((a, i) => a + i.amountCents, 0)) : '–'}</span><span className="l">Invoices overdue · {overdue?.length ?? 0}</span></Link>
          : <div className="kpi"><span className="v">{week.length}</span><span className="l">Scheduled this week</span></div>}
        <div className={`kpi ${queue.failed ? 'warn' : ''}`}><span className="v">{queue.waiting + queue.failed}</span><span className="l">On this device, not yet uploaded</span></div>
      </div>
      {can('schedule.view') && (
        <section className="card">
          <div className="hd"><h2 className="h2">Next 7 days</h2><span className="sp" /><Link className="lnk" to="/schedule">Lookahead</Link></div>
          {rows.length ? <div className="list">{rows.slice(0, 10).map((r) => r.node)}{rows.length > 10 && <Link className="lnk" to="/schedule">{rows.length - 10} more</Link>}</div>
            : <div className="mute">Nothing scheduled in the next 7 days.</div>}
        </section>
      )}
      <section className="card">
        <div className="hd"><h2 className="h2">Current projects</h2><span className="sp" /><Link className="lnk" to="/projects">All projects</Link></div>
        <div className="pgrid">{projects.map((p) => (
          <div key={p.id} className="pcard-wrap"><ProjectCard p={p} waiting={queue.items.filter((i) => i.projectId === p.id).length} /><CaptureButton project={p} className="btn sm" label="Photo" /></div>
        ))}</div>
        {data && !projects.length && <Empty icon="folder" title="No current projects">{can('project.create') ? <Link className="btn pri" to="/projects">Create a project</Link> : 'Ask your office to add one.'}</Empty>}
      </section>
    </>
  );
}
