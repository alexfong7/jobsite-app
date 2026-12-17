import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_PERMISSIONS, OWNER_LOCKED, OWNER_ONLY, PERMISSION_GROUPS, ROLE_HELP, ROLE_LABEL, ROLES, type Invite, type Permission, type Role } from '@jobsite/shared';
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
  const [permFor, setPermFor] = useState<{ userId: string; name: string } | null>(null);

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
              <span className="grow"><span className="t">{m.name}{m.userId === me?.user.id && <span className="mute"> (you)</span>}{m.customised && <span className="chip c-warn sm-chip">Custom permissions</span>}</span><span className="small mute">{m.email} · joined {fmtDate(m.joinedAt)}</span></span>
              {manage && <button className="btn sm" onClick={() => setPermFor(m)} aria-label={`Permissions for ${m.name}`}><Icon n="lock" /><span className="hide-s">Permissions</span></button>}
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
      {permFor && <PersonPermissions userId={permFor.userId} name={permFor.name} onClose={(changed) => { setPermFor(null); if (changed) void members.reload(); }} />}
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

/** What each role can do in this company. Owners can change Office and Field; owner-only rights stay with owners. */
function PermissionTable() {
  const { can, toast, refresh } = useApp();
  const [open, setOpen] = useState(false);
  const perms = useCached('company:perms', () => api.companyPermissions(), []);
  const edit = can('company.settings');
  const [draft, setDraft] = useState<Record<string, Set<string>> | null>(null);
  const [saving, setSaving] = useState(false);
  const r = perms.data?.resolved;
  const cur = draft ?? (r ? Object.fromEntries(ROLES.map((x) => [x, new Set(r[x])])) : null);
  const locked = (role: Role, p: Permission) => role === 'owner' ? OWNER_LOCKED.includes(p) || !edit : OWNER_ONLY.includes(p) || !edit;
  const toggle = (role: Role, p: Permission) => {
    if (!cur) return;
    const next = Object.fromEntries(ROLES.map((x) => [x, new Set(cur[x])]));
    if (next[role]!.has(p)) next[role]!.delete(p); else next[role]!.add(p);
    setDraft(next);
  };
  const save = async () => {
    if (!cur) return;
    setSaving(true);
    try {
      const body = Object.fromEntries(ROLES.map((role) => {
        const def = new Set<string>(DEFAULT_PERMISSIONS[role]);
        return [role, { grant: [...cur[role]!].filter((p) => !def.has(p)), revoke: [...def].filter((p) => !cur[role]!.has(p)) }];
      }));
      await api.setCompanyPermissions(body);
      setDraft(null); await perms.reload(); await refresh(); toast('Permissions saved');
    } catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save'); } finally { setSaving(false); }
  };
  const reset = (role: Role) => { if (!cur) return; setDraft({ ...cur, [role]: new Set(DEFAULT_PERMISSIONS[role]) }); };
  return (
    <div>
      <button className="lnk" onClick={() => setOpen(!open)}>{open ? 'Hide' : edit ? 'Show and change' : 'Show'} detailed permissions</button>
      {open && cur && (
        <div className="tscroll">
          <table className="ptable perm">
            <thead><tr><th />{ROLES.map((role) => <th key={role}>{ROLE_LABEL[role]}</th>)}</tr></thead>
            <tbody>{PERMISSION_GROUPS.flatMap(({ title, items }) => [
              <tr key={title} className="grp"><td colSpan={4}>{title}</td></tr>,
              ...items.map(([p, label]) => <tr key={p}><td>{label}</td>{ROLES.map((role) => (
                <td key={role} className="c">{edit
                  ? <input type="checkbox" aria-label={`${ROLE_LABEL[role]}: ${label}`} checked={cur[role]!.has(p)} disabled={locked(role, p)} onChange={() => toggle(role, p)} />
                  : cur[role]!.has(p) ? <Icon n="check" className="ok-t" /> : <span className="mute">–</span>}</td>
              ))}</tr>),
            ])}</tbody>
          </table>
          {edit ? (
            <div className="tools wrapr">
              <span className="mute small grow">Greyed boxes are fixed: owners always keep team, settings and plan control, and only owners can have them.</span>
              <button className="btn sm" onClick={() => reset('office')}>Reset Office</button>
              <button className="btn sm" onClick={() => reset('field')}>Reset Field</button>
              <button className="btn sm" disabled={!draft} onClick={() => setDraft(null)}>Undo changes</button>
              <button className="btn sm pri" disabled={!draft || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save permissions'}</button>
            </div>
          ) : <p className="mute small">Only owners can change these.</p>}
        </div>
      )}
    </div>
  );
}

/** Adjust one person's permissions on top of their role. */
function PersonPermissions({ userId, name, onClose }: { userId: string; name: string; onClose: (changed: boolean) => void }) {
  const { toast } = useApp();
  const [data, setData] = useState<{ role: Role; roleResolved: Permission[]; resolved: Permission[] } | null>(null);
  const [on, setOn] = useState<Set<Permission>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api.memberPermissions(userId).then((d) => { setData(d); setOn(new Set(d.resolved)); }); }, [userId]);
  if (!data) return <Modal title={`Permissions for ${name}`} onClose={() => onClose(false)}><p className="mute">Loading…</p></Modal>;
  const base = new Set(data.roleResolved);
  const grant = [...on].filter((p) => !base.has(p)), revoke = [...base].filter((p) => !on.has(p));
  const fixed = (p: Permission) => data.role === 'owner' ? OWNER_LOCKED.includes(p) : OWNER_ONLY.includes(p);
  const save = async (g: string[], r: string[]) => {
    setBusy(true);
    try { await api.setMemberPermissions(userId, { grant: g, revoke: r }); toast(`Permissions for ${name} saved`); onClose(true); }
    catch (e) { toast(e instanceof ApiError ? e.message : 'Could not save'); setBusy(false); }
  };
  return (
    <Modal title={`Permissions for ${name}`} onClose={() => onClose(false)} wide>
      <p className="mute small">Starts from the {ROLE_LABEL[data.role]} role. Changes here apply to {name} only. <b className="c-warn">Highlighted</b> rows differ from the role.</p>
      <div className="tscroll tall">
        <table className="ptable perm">
          <tbody>{PERMISSION_GROUPS.flatMap(({ title, items }) => [
            <tr key={title} className="grp"><td colSpan={2}>{title}</td></tr>,
            ...items.map(([p, label]) => (
              <tr key={p} className={on.has(p) !== base.has(p) ? 'diff' : ''}>
                <td><label className="chk"><input type="checkbox" checked={on.has(p)} disabled={fixed(p)}
                  onChange={() => { const n = new Set(on); if (n.has(p)) n.delete(p); else n.add(p); setOn(n); }} />{label}</label></td>
                <td className="small mute">{on.has(p) !== base.has(p) ? (on.has(p) ? 'added for this person' : 'removed for this person') : ''}</td>
              </tr>
            )),
          ])}</tbody>
        </table>
      </div>
      <div className="acts">
        <button className="btn" disabled={busy || (!grant.length && !revoke.length && data.resolved.length === data.roleResolved.length)} onClick={() => void save([], [])}>Use role defaults</button>
        <span className="sp" />
        <button className="btn" onClick={() => onClose(false)}>Cancel</button>
        <button className="btn pri" disabled={busy} onClick={() => void save(grant, revoke)}>Save</button>
      </div>
    </Modal>
  );
}
