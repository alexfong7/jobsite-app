import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { SCHEDULE_STATUSES, type Member, type Project, type ScheduleItem } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { addDays, Confirm, Empty, Field, fmtDay, Icon, Modal, parseYmd, today, weekStart, ymd } from '../components/ui';
import { useApp, useCached } from '../state';
import { colorFor } from './Projects';

/*
 * Schedule: a month calendar and a weekly lookahead built from the same dated items.
 * Deliberately not a Gantt chart (founder restriction): no dependencies or critical path.
 */
const STATUS_LABEL: Record<ScheduleItem['status'], string> = { planned: 'Planned', in_progress: 'In progress', done: 'Done' };
const STATUS_CHIP: Record<ScheduleItem['status'], string> = { planned: 'c-n', in_progress: 'c-sub', done: 'c-ok' };
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const covers = (it: ScheduleItem, day: string) => it.startDate <= day && it.endDate >= day;
const span = (it: ScheduleItem) => (it.startDate === it.endDate ? fmtDay(it.startDate, { month: 'short', day: 'numeric' }) : `${fmtDay(it.startDate, { month: 'short', day: 'numeric' })} – ${fmtDay(it.endDate, { month: 'short', day: 'numeric' })}`);

function useScheduleData(from: string, to: string, projectId: string, mine: boolean) {
  const f = { from, to, projectId, mine: mine ? '1' : '' };
  return useCached(`schedule:${JSON.stringify(f)}`, () => api.schedule(f), [from, to, projectId, mine]);
}

export function Schedule() {
  const { can } = useApp();
  const [sp, setSp] = useSearchParams();
  const view = sp.get('view') === 'month' ? 'month' : 'lookahead';
  const [projectId, setProjectId] = useState('');
  const [mine, setMine] = useState(false);
  const [editing, setEditing] = useState<ScheduleItem | { startDate: string } | null>(null);
  const projects = useCached('projects:current:', () => api.projects('current'), []).data?.projects ?? [];
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <div className="tools">
        <h1 className="h1 grow">Schedule</h1>
        <div className="seg">
          <button className={view === 'lookahead' ? 'on' : ''} onClick={() => setSp({ view: 'lookahead' })}><Icon n="list" />Lookahead</button>
          <button className={view === 'month' ? 'on' : ''} onClick={() => setSp({ view: 'month' })}><Icon n="calendar" />Month</button>
        </div>
        {can('schedule.manage') && <button className="btn pri" onClick={() => setEditing({ startDate: today() })}><Icon n="plus" />Add work</button>}
      </div>
      <div className="tools">
        <select className="sel" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
          <option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label className="chk"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only work assigned to me</label>
      </div>
      {view === 'month'
        ? <MonthView key={reloadKey} projectId={projectId} mine={mine} onOpen={setEditing} />
        : <Lookahead key={reloadKey} projectId={projectId} mine={mine} onOpen={setEditing} printable />}
      {editing && <ItemForm item={'id' in editing ? editing : null} startDate={editing.startDate} projects={projects} defaultProject={projectId}
        onClose={() => setEditing(null)} onSaved={() => setReloadKey((k) => k + 1)} />}
    </>
  );
}

function MonthView({ projectId, mine, onOpen }: { projectId: string; mine: boolean; onOpen: (x: ScheduleItem | { startDate: string }) => void }) {
  const { can } = useApp();
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [picked, setPicked] = useState(today());
  const first = `${month}-01`;
  const gridStart = weekStart(first);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const data = useScheduleData(days[0]!, days[41]!, projectId, mine);
  const items = data.data?.items ?? [];
  const shift = (n: number) => { const d = parseYmd(first); d.setMonth(d.getMonth() + n); setMonth(ymd(d).slice(0, 7)); };
  const dayItems = items.filter((it) => covers(it, picked));
  return (
    <section className="stack">
      <div className="tools">
        <button className="btn sm" onClick={() => shift(-1)} aria-label="Previous month"><Icon n="back" /></button>
        <h2 className="h2 mw">{parseYmd(first).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <button className="btn sm" onClick={() => shift(1)} aria-label="Next month"><Icon n="chev" /></button>
        <button className="btn sm" onClick={() => { setMonth(today().slice(0, 7)); setPicked(today()); }}>Today</button>
      </div>
      {data.stale && <div className="note">Offline: schedule from your last visit.</div>}
      <div className="cal" role="grid">
        {DOW.map((d) => <div key={d} className="cal-h">{d}</div>)}
        {days.map((d) => {
          const its = items.filter((it) => covers(it, d));
          return (
            <div key={d} role="gridcell" className={`cal-d ${d.slice(0, 7) !== month ? 'out' : ''} ${d === today() ? 'now' : ''} ${d === picked ? 'picked' : ''}`}
              onClick={() => setPicked(d)} onDoubleClick={() => can('schedule.manage') && onOpen({ startDate: d })}>
              <span className="n">{Number(d.slice(8))}</span>
              {its.slice(0, 3).map((it) => (
                <button key={it.id} className={`cal-i ${it.status === 'done' ? 'done' : ''}`} style={{ borderLeftColor: colorFor(it.projectId) }}
                  onClick={(e) => { e.stopPropagation(); onOpen(it); }} title={`${it.title} · ${it.projectName}`}>{it.title}</button>
              ))}
              {its.length > 3 && <span className="cal-more">+{its.length - 3} more</span>}
              <span className="cal-dots">{its.slice(0, 4).map((it) => <i key={it.id} style={{ background: colorFor(it.projectId) }} />)}</span>
            </div>
          );
        })}
      </div>
      <div className="card">
        <div className="hd"><h2 className="h2">{fmtDay(picked, { weekday: 'long', month: 'long', day: 'numeric' })}</h2><span className="sp" />
          {can('schedule.manage') && <button className="btn sm" onClick={() => onOpen({ startDate: picked })}><Icon n="plus" />Add</button>}</div>
        {dayItems.length ? <div className="list">{dayItems.map((it) => <ItemRow key={it.id} it={it} onOpen={onOpen} />)}</div> : <div className="mute">Nothing scheduled.</div>}
      </div>
    </section>
  );
}

function ItemRow({ it, onOpen, showProject = true }: { it: ScheduleItem; onOpen: (x: ScheduleItem) => void; showProject?: boolean }) {
  return (
    <button className="row rec" onClick={() => onOpen(it)}>
      <span className="dot" style={{ background: colorFor(it.projectId) }} />
      <span className="grow">
        <span className={`t ${it.status === 'done' ? 'strike' : ''}`}>{it.title}</span>
        <span className="small mute">{[showProject && it.projectName, span(it), it.crew, it.assignee?.name].filter(Boolean).join(' · ')}</span>
      </span>
      <span className={`chip ${STATUS_CHIP[it.status]}`}>{STATUS_LABEL[it.status]}</span>
    </button>
  );
}

/** The next one to three weeks, day by day. What crews and subs need to know on Monday morning. */
export function Lookahead({ projectId, mine, onOpen, printable, fixed }: { projectId: string; mine: boolean; onOpen: (x: ScheduleItem | { startDate: string }) => void; printable?: boolean; fixed?: boolean }) {
  const [weeks, setWeeks] = useState(2);
  const [start, setStart] = useState(() => weekStart(today()));
  const end = addDays(start, weeks * 7 - 1);
  const data = useScheduleData(start, end, projectId, mine);
  const items = data.data?.items ?? [];
  const days = Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
  return (
    <section className="stack">
      <div className="tools">
        <button className="btn sm" onClick={() => setStart(addDays(start, -7))} aria-label="Previous week"><Icon n="back" /></button>
        <h2 className="h2 mw">{fmtDay(start, { month: 'short', day: 'numeric' })} – {fmtDay(end, { month: 'short', day: 'numeric' })}</h2>
        <button className="btn sm" onClick={() => setStart(addDays(start, 7))} aria-label="Next week"><Icon n="chev" /></button>
        {start !== weekStart(today()) && <button className="btn sm" onClick={() => setStart(weekStart(today()))}>This week</button>}
        <span className="grow" />
        <div className="seg">{[1, 2, 3].map((w) => <button key={w} className={weeks === w ? 'on' : ''} onClick={() => setWeeks(w)}>{w} wk</button>)}</div>
        {printable && <Link className="btn sm" target="_blank" to={`/print/lookahead?${new URLSearchParams({ from: start, weeks: String(weeks), projectId, mine: mine ? '1' : '' })}`}><Icon n="print" />Print</Link>}
      </div>
      {data.stale && <div className="note">Offline: schedule from your last visit.</div>}
      {data.data && !items.length && <Empty icon="calendar" title="Nothing scheduled in these weeks" />}
      {items.length > 0 && Array.from({ length: weeks }, (_, w) => (
        <div key={w} className="card flush">
          <div className="sumrow"><b>Week of {fmtDay(days[w * 7]!, { month: 'long', day: 'numeric' })}</b></div>
          <div className="la">
            {days.slice(w * 7, w * 7 + 7).map((d) => {
              const its = items.filter((it) => covers(it, d));
              const weekend = parseYmd(d).getDay() % 6 === 0;
              if (weekend && !its.length) return null;
              return (
                <div key={d} className={`la-d ${d === today() ? 'now' : ''}`}>
                  <div className="la-h">{fmtDay(d, { weekday: 'short' })}<b>{fmtDay(d, { day: 'numeric' })}</b></div>
                  <div className="la-items">
                    {its.length ? its.map((it) => <ItemRow key={it.id} it={it} onOpen={onOpen} showProject={!fixed} />) : <span className="mute small">—</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </section>
  );
}

/** The schedule tab on a project page. */
export function ProjectSchedule({ project }: { project: Project }) {
  const { can } = useApp();
  const [editing, setEditing] = useState<ScheduleItem | { startDate: string } | null>(null);
  const [k, setK] = useState(0);
  return (
    <>
      {can('schedule.manage') && project.status !== 'archived' && <div className="tools"><button className="btn pri" onClick={() => setEditing({ startDate: today() })}><Icon n="plus" />Add work</button></div>}
      <Lookahead key={k} projectId={project.id} mine={false} onOpen={setEditing} fixed printable />
      {editing && <ItemForm item={'id' in editing ? editing : null} startDate={editing.startDate} projects={[project]} defaultProject={project.id}
        onClose={() => setEditing(null)} onSaved={() => setK((x) => x + 1)} />}
    </>
  );
}

function ItemForm({ item, startDate, projects, defaultProject, onClose, onSaved }: {
  item: ScheduleItem | null; startDate: string; projects: Project[]; defaultProject: string; onClose: () => void; onSaved: () => void;
}) {
  const { can, toast } = useApp();
  const manage = can('schedule.manage');
  const [id] = useState(() => item?.id ?? crypto.randomUUID());
  const members = useCached('members', () => api.members(), []).data?.members ?? [] as Member[];
  const [f, setF] = useState({
    projectId: item?.projectId ?? defaultProject ?? projects[0]?.id ?? '', title: item?.title ?? '',
    startDate: item?.startDate ?? startDate, endDate: item?.endDate ?? startDate, crew: item?.crew ?? '',
    assigneeId: item?.assignee?.id ?? '', status: item?.status ?? 'planned', notes: item?.notes ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    const v = e.target.value;
    // Moving the start keeps the length of the job.
    if (k === 'startDate' && f.endDate) {
      const len = Math.round((parseYmd(f.endDate).getTime() - parseYmd(f.startDate).getTime()) / 864e5);
      setF({ ...f, startDate: v, endDate: v ? addDays(v, Math.max(0, len)) : f.endDate });
    } else setF({ ...f, [k]: v });
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!f.projectId) { setErr('Choose a project'); return; }
    if (f.endDate < f.startDate) { setErr('End date must be on or after the start date'); return; }
    setBusy(true); setErr(null);
    try {
      const body = { ...f, assigneeId: f.assigneeId || null };
      if (item) await api.updateScheduleItem(id, { ...body, version: item.version });
      else await api.createScheduleItem({ id, ...body });
      toast(item ? 'Schedule updated' : 'Added to the schedule'); onSaved(); onClose();
    } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not save'); } finally { setBusy(false); }
  }
  async function remove() {
    try {
      await api.deleteScheduleItem(id); onSaved(); onClose();
      toast('Removed from the schedule', { label: 'Undo', run: () => void api.restoreScheduleItem(id).then(onSaved) });
    } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not remove'); }
  }
  if (!manage && item) {
    return (
      <Modal title={item.title} onClose={onClose}>
        <div className="chips"><span className={`chip ${STATUS_CHIP[item.status]}`}>{STATUS_LABEL[item.status]}</span></div>
        <div><b>{item.projectName}</b></div>
        <div className="mute">{span(item)}{item.crew && ` · ${item.crew}`}{item.assignee && ` · ${item.assignee.name}`}</div>
        {item.notes && <p>{item.notes}</p>}
      </Modal>
    );
  }
  return (
    <Modal title={item ? 'Edit scheduled work' : 'Schedule work'} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <div className="fg">
          <Field label="What" full><input required maxLength={140} value={f.title} onChange={set('title')} placeholder="e.g. Drywall hang, level 1" data-autofocus /></Field>
          <Field label="Project" full><select value={f.projectId} onChange={set('projectId')} required>
            {!f.projectId && <option value="">Choose…</option>}{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Start"><input type="date" required value={f.startDate} onChange={set('startDate')} /></Field>
          <Field label="End"><input type="date" required min={f.startDate} value={f.endDate} onChange={set('endDate')} /></Field>
          <Field label="Crew or subcontractor"><input maxLength={120} value={f.crew} onChange={set('crew')} placeholder="e.g. Summit Drywall" /></Field>
          <Field label="Team member"><select value={f.assigneeId} onChange={set('assigneeId')}><option value="">Nobody in particular</option>{members.map((m) => <option key={m.userId} value={m.userId}>{m.name}</option>)}</select></Field>
          <Field label="Status"><select value={f.status} onChange={set('status')}>{SCHEDULE_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></Field>
          <Field label="Notes" full><textarea rows={2} maxLength={1000} value={f.notes} onChange={set('notes')} /></Field>
        </div>
        {err && <div className="err">{err}</div>}
        <div className="acts spread">
          <div>{item && <button type="button" className="btn" onClick={() => setConfirmDel(true)}><Icon n="trash" />Remove</button>}</div>
          <div className="tools"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy}>{item ? 'Save' : 'Add'}</button></div>
        </div>
      </form>
      {confirmDel && <Confirm title="Remove from the schedule?" action="Remove" danger onYes={() => void remove()} onClose={() => setConfirmDel(false)}>You can undo right after.</Confirm>}
    </Modal>
  );
}

export function LookaheadPrint() {
  const [sp] = useSearchParams();
  const { me } = useApp();
  const from = sp.get('from') || weekStart(today());
  const weeks = Math.min(3, Math.max(1, Number(sp.get('weeks')) || 2));
  const to = addDays(from, weeks * 7 - 1);
  const [items, setItems] = useState<ScheduleItem[] | null>(null);
  useEffect(() => { void api.schedule({ from, to, projectId: sp.get('projectId') || '', mine: sp.get('mine') || '' }).then((r) => setItems(r.items)); }, [sp.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const days = useMemo(() => Array.from({ length: weeks * 7 }, (_, i) => addDays(from, i)), [from, weeks]);
  if (!items) return <div className="print-page mute">Preparing…</div>;
  const projectName = sp.get('projectId') ? items[0]?.projectName ?? 'Project' : 'All projects';
  return (
    <div className="print-page">
      <div className="no-print tools"><button className="btn pri" onClick={() => window.print()}><Icon n="print" />Print</button></div>
      <header className="ph-head">
        <div><h1>{weeks}-week lookahead</h1><div>{me?.company.name} · {projectName}</div></div>
        <div className="r">{fmtDay(from, { month: 'short', day: 'numeric' })} – {fmtDay(to, { month: 'short', day: 'numeric', year: 'numeric' })}<br />Printed {new Date().toLocaleString()}</div>
      </header>
      <table className="ptable la-print">
        <thead><tr><th style={{ width: '16%' }}>Day</th><th>Work</th><th style={{ width: '22%' }}>Project</th><th style={{ width: '20%' }}>Crew / person</th><th style={{ width: '10%' }}>Status</th></tr></thead>
        <tbody>{days.flatMap((d) => {
          const its = items.filter((it) => covers(it, d));
          const weekend = parseYmd(d).getDay() % 6 === 0;
          if (!its.length) return weekend ? [] : [<tr key={d} className="empty-day"><td>{fmtDay(d)}</td><td colSpan={4}>—</td></tr>];
          return its.map((it, i) => (
            <tr key={d + it.id} className={i === 0 ? 'first' : ''}>
              <td>{i === 0 ? fmtDay(d) : ''}</td>
              <td>{it.title}{it.startDate !== it.endDate && <span className="small"> ({span(it)})</span>}</td>
              <td>{it.projectName}</td><td>{[it.crew, it.assignee?.name].filter(Boolean).join(' · ')}</td><td>{STATUS_LABEL[it.status]}</td>
            </tr>
          ));
        })}</tbody>
      </table>
    </div>
  );
}
