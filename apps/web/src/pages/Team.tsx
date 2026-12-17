import { useState, type FormEvent } from 'react';
import { ROLE_HELP, ROLE_LABEL, ROLES, type Invite, type Role } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { Empty, Field, fmtDate, fmtWhen, Icon, Modal } from '../components/ui';
import { useApp, useCached } from '../state';

export function Team() {
  const { me, can, toast } = useApp();
  const members = useCached('members', () => api.members(), []);
  const manage = can('member.manage');
  const invites = useCached('invites', () => (manage ? api.invites() : Promise.resolve({ invites: [] as Invite[] })), [manage]);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast(ok); await members.reload(); await invites.reload(); } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save'); }
  };

  return (
    <>
      <div className="tools"><h1 className="h1 grow">Team</h1>{manage && <button className="btn pri" onClick={() => setInviting(true)}><Icon n="plus" />Invite someone</button>}</div>
      <section className="card">
        <div className="list">
          {members.data?.members.map((m) => (
            <div className="row" key={m.userId}>
              <span className="av2">{m.name.split(' ').map((w) => w[0]).join('').slice(0, 2)}</span>
              <span className="grow"><span className="t">{m.name}{m.userId === me?.user.id && <span className="mute"> (you)</span>}</span><span className="small mute">{m.email} · joined {fmtDate(m.joinedAt)}</span></span>
              {manage && m.userId !== me?.user.id ? (
                <>
                  <select aria-label={`Role for ${m.name}`} value={m.role} onChange={(e) => void act(() => api.setRole(m.userId, e.target.value), `${m.name} is now ${ROLE_LABEL[e.target.value as Role]}`)}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                  <button className="btn sm ghost" onClick={() => setRemoving(m)} aria-label={`Remove ${m.name}`}><Icon n="trash" /></button>
                </>
              ) : <span className="chip c-n">{ROLE_LABEL[m.role]}</span>}
            </div>
          ))}
        </div>
      </section>
      {manage && invites.data && invites.data.invites.length > 0 && (
        <section className="card">
          <div className="hd"><h2 className="h2">Pending invites</h2></div>
          <div className="list">{invites.data.invites.map((i) => (
            <div className="row" key={i.id}><span className="grow"><span className="t">{i.email}</span><span className="small mute">{ROLE_LABEL[i.role]} · expires {fmtWhen(i.expiresAt)}</span></span>
              <button className="btn sm" onClick={() => void act(() => api.revokeInvite(i.id), 'Invite cancelled')}>Cancel</button></div>
          ))}</div>
        </section>
      )}
      <section className="card">
        <div className="hd"><h2 className="h2">What each role can do</h2></div>
        <div className="list">{ROLES.map((r) => <div className="row" key={r}><span className="chip c-n role-chip">{ROLE_LABEL[r]}</span><span className="grow">{ROLE_HELP[r]}</span></div>)}</div>
        <PermissionTable />
      </section>
      {members.data && !members.data.members.length && <Empty icon="users" title="No team members" />}
      {inviting && <InviteForm onClose={() => { setInviting(false); void invites.reload(); }} />}
      {removing && (
        <Modal title={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}>
          <p>They lose access right away. Photos they took stay with each project.</p>
          <div className="acts"><button className="btn" onClick={() => setRemoving(null)}>Cancel</button><button className="btn pri" data-autofocus onClick={() => { void act(() => api.removeMember(removing.userId), `${removing.name} removed`); setRemoving(null); }}>Remove</button></div>
        </Modal>
      )}
    </>
  );
}

function InviteForm({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState(''); const [role, setRole] = useState<Role>('field');
  const [link, setLink] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr(null);
    try { setLink((await api.invite({ email, role })).invite.link ?? null); } catch (x) { setErr(x instanceof ApiError ? x.message : 'Could not create invite'); }
  }
  return (
    <Modal title="Invite someone" onClose={onClose}>
      {link ? (
        <div className="stack">
          <p>Send this link to <b>{email}</b> by text or email. It works once and expires in 7 days. For security it is not shown again.</p>
          <div className="linkbox"><code>{link}</code></div>
          <div className="acts"><button className="btn pri" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}><Icon n="copy" />{copied ? 'Copied' : 'Copy link'}</button><button className="btn" onClick={onClose}>Done</button></div>
        </div>
      ) : (
        <form onSubmit={submit} className="stack">
          <Field label="Their email"><input id="inv_email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} data-autofocus /></Field>
          <Field label="Role" hint={ROLE_HELP[role]}><select id="inv_role" value={role} onChange={(e) => setRole(e.target.value as Role)}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></Field>
          {err && <div className="err" role="alert">{err}</div>}
          <div className="acts"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn pri">Create invite link</button></div>
          <div className="mute small">Email sending comes later. For now you send the link yourself.</div>
        </form>
      )}
    </Modal>
  );
}

export function Activity() {
  const { data, error } = useCached('audit', () => api.audit(), []);
  return (
    <>
      <h1 className="h1">Activity</h1>
      <div className="mute">Every change to projects, photos and the team, with who made it. This record cannot be edited.</div>
      {error && !data && <div className="err">{error}</div>}
      <section className="card"><div className="list">
        {data?.entries.map((e) => (
          <div className="row" key={e.id}><span className="ty"><Icon n={e.entity === 'photos' ? 'camera' : e.entity === 'projects' ? 'folder' : 'users'} /></span>
            <span className="grow"><span className="t">{e.summary}</span><span className="small mute">{e.actor || 'System'} · {fmtWhen(e.at)}</span></span></div>
        ))}
        {data && !data.entries.length && <div className="empty">No activity yet.</div>}
      </div></section>
    </>
  );
}

const PERM_GROUPS: [string, string[]][] = [
  ['Projects', ['project.view', 'project.view.archived', 'project.create', 'project.edit', 'project.archive']],
  ['Photos', ['photo.add', 'photo.edit.own', 'photo.edit.any', 'photo.delete.any']],
  ['Receipts', ['receipt.add', 'receipt.view.any', 'receipt.review']],
  ['Invoices', ['invoice.view', 'invoice.manage']],
  ['Schedule', ['schedule.view', 'schedule.manage']],
  ['Documents', ['doc.view', 'doc.manage']],
  ['Team', ['member.manage', 'audit.view', 'company.settings']],
];
const PERM_LABEL: Record<string, string> = {
  'project.view': 'See current projects', 'project.view.archived': 'See archived projects', 'project.create': 'Create projects', 'project.edit': 'Edit projects', 'project.archive': 'Archive and restore',
  'photo.add': 'Add photos', 'photo.edit.own': 'Edit own photos', 'photo.edit.any': 'Edit anyone\'s photos', 'photo.delete.any': 'Remove anyone\'s photos',
  'receipt.add': 'Add receipts', 'receipt.view.any': 'See everyone\'s receipts', 'receipt.review': 'Review receipts',
  'invoice.view': 'See incoming invoices', 'invoice.manage': 'Enter and update invoices',
  'schedule.view': 'See the schedule', 'schedule.manage': 'Plan the schedule', 'doc.view': 'Open documents', 'doc.manage': 'Upload documents',
  'member.manage': 'Invite and manage people', 'audit.view': 'See the activity log', 'company.settings': 'Company settings',
};

/** What each role can do in this company, as the server resolves it. Read-only for now. */
function PermissionTable() {
  const [open, setOpen] = useState(false);
  const perms = useCached('company:perms', () => api.companyPermissions(), []);
  const r = perms.data?.resolved;
  return (
    <div>
      <button className="lnk" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'} detailed permissions</button>
      {open && r && (
        <div className="tscroll">
          <table className="ptable perm">
            <thead><tr><th />{ROLES.map((role) => <th key={role}>{ROLE_LABEL[role]}</th>)}</tr></thead>
            <tbody>{PERM_GROUPS.flatMap(([g, ps]) => [
              <tr key={g} className="grp"><td colSpan={4}>{g}</td></tr>,
              ...ps.map((p) => <tr key={p}><td>{PERM_LABEL[p]}</td>{ROLES.map((role) => <td key={role} className="c">{r[role]?.includes(p) ? <Icon n="check" className="ok-t" /> : <span className="mute">–</span>}</td>)}</tr>),
            ])}</tbody>
          </table>
          <p className="mute small">These are the starting permissions. They can be adjusted per company later without changing the app.</p>
        </div>
      )}
    </div>
  );
}
