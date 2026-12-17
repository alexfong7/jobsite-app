import { useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { BRAND, ROLE_LABEL } from '@jobsite/shared';
import type { Permission, Project } from '@jobsite/shared';
import { api } from '../api';
import { cacheGet } from '../offline/db';
import { queue, useApp, useQueue } from '../state';
import { NotificationBanner } from '../pages/Storage';
import { CaptureSheet } from './Capture';
import { PendingTiny, statusLabel } from './Pending';
import { Confirm, fmtBytes, fmtWhen, Icon, Modal } from './ui';

interface NavItem { to: string; label: string; icon: string; end?: boolean; perm?: Permission }
const NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: 'home', end: true },
  { to: '/projects', label: 'Projects', icon: 'folder', perm: 'project.view' },
  { to: '/schedule', label: 'Schedule', icon: 'calendar', perm: 'schedule.view' },
  { to: '/receipts', label: 'Receipts', icon: 'receipt', perm: 'receipt.view.own' },
  { to: '/invoices', label: 'Invoices', icon: 'invoice', perm: 'invoice.view' },
  { to: '/team', label: 'Team', icon: 'users', perm: 'member.view' },
  { to: '/storage', label: 'Plan & storage', icon: 'storage', perm: 'storage.view' },
  { to: '/activity', label: 'Activity', icon: 'log', perm: 'audit.view' },
];

export function Shell({ children }: { children: ReactNode }) {
  const { me, can, signOut } = useApp();
  const [sheet, setSheet] = useState<Project[] | null>(null);
  const [more, setMore] = useState(false);
  const [leaving, setLeaving] = useState(0);
  // Ask the queue itself (not the last rendered state) so the warning is never skipped.
  const startSignOut = async () => { const n = (await queue.list()).length; if (n) setLeaving(n); else void signOut(); };
  const nav = NAV.filter((n) => !n.perm || can(n.perm));
  const tabs = nav.filter((n) => ['/', '/projects', '/schedule'].includes(n.to)).slice(0, 2);
  const rest = nav.filter((n) => !tabs.includes(n));
  const canCapture = can('photo.add') || can('receipt.add');
  const openSheet = async () => {
    try { setSheet((await api.projects()).projects); }
    catch { setSheet((await cacheGet<{ projects: Project[] }>('projects:current:'))?.data.projects || []); }
  };
  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="logo"><span className="mark"><svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10M9 20v-6h6v6" /></svg></span>{BRAND.name}</div>
        <div className="co"><span className="av">{initials(me?.company.name)}</span><div><div className="co-n">{me?.company.name}</div><div className="co-r">{me && ROLE_LABEL[me.role]}</div></div></div>
        {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav ${isActive ? 'on' : ''}`}><Icon n={n.icon} />{n.label}</NavLink>)}
        <div className="side-foot">
          <div>{me?.user.name}</div>
          <button className="nav" onClick={() => void startSignOut()}><Icon n="out" />Sign out</button>
        </div>
      </nav>
      <div className="main">
        <header className="top">
          <span className="top-brand only-m"><span className="mark sm"><svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10M9 20v-6h6v6" /></svg></span><span className="ell">{me?.company.name}</span></span>
          <span className="sp" />
          <SyncBadge />
        </header>
        <main className="content" id="content"><div className="wrap"><NotificationBanner />{children}</div></main>
        <nav className="tabbar" aria-label="Main">
          {tabs.map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `tab ${isActive ? 'on' : ''}`}><Icon n={n.icon} />{n.label}</NavLink>)}
          {canCapture && <button className="tab big" onClick={() => void openSheet()}><span className="b"><Icon n="camera" /></span>Capture</button>}
          {nav.find((n) => n.to === '/schedule') && <NavLink to="/schedule" className={({ isActive }) => `tab ${isActive ? 'on' : ''}`}><Icon n="calendar" />Schedule</NavLink>}
          <button className={`tab ${more ? 'on' : ''}`} onClick={() => setMore(true)}><Icon n="more" />More</button>
        </nav>
      </div>
      {sheet && <CaptureSheet projects={sheet} onClose={() => setSheet(null)} />}
      {more && <MoreMenu items={rest.filter((n) => n.to !== '/schedule')} onClose={() => setMore(false)} onSignOut={() => { setMore(false); void startSignOut(); }} />}
      {leaving > 0 && <SignOut n={leaving} onClose={() => setLeaving(0)} />}
    </div>
  );
}

function MoreMenu({ items, onClose, onSignOut }: { items: NavItem[]; onClose: () => void; onSignOut: () => void }) {
  const go = useNavigate();
  const { me } = useApp();
  return (
    <Modal title="More" onClose={onClose}>
      <div className="list">
        {items.map((n) => <button key={n.to} className="row pick" onClick={() => { onClose(); go(n.to); }}><Icon n={n.icon} />{n.label}</button>)}
        <button className="row pick" onClick={onSignOut}><Icon n="out" />Sign out <span className="mute small">({me?.user.name})</span></button>
      </div>
    </Modal>
  );
}

/** Signing out with captures still waiting: say plainly what happens to them. */
function SignOut({ n, onClose }: { n: number; onClose: () => void }) {
  const { signOut } = useApp();
  const out = () => { onClose(); void signOut(); };
  return (
    <Confirm title="Sign out?" action="Sign out anyway" onYes={out} onClose={onClose}>
      <p><b>{n} capture{n > 1 ? 's have' : ' has'} not uploaded yet.</b> {n > 1 ? 'They stay' : 'It stays'} on this device, locked so nobody else who signs in here can see {n > 1 ? 'them' : 'it'}.
        {' '}{n > 1 ? 'They upload' : 'It uploads'} the next time you sign in on this device with signal.</p>
      <p className="mute small">To upload now, cancel and wait until the badge shows "All uploaded".</p>
    </Confirm>
  );
}

const initials = (s?: string) => (s || '').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Always-visible answer to "did my photos and receipts make it?" */
export function SyncBadge() {
  const q = useQueue();
  const { offline } = useApp();
  const [open, setOpen] = useState(false);
  let cls = 'ok', text = 'All uploaded', icon = 'cloud';
  if (q.failed) { cls = 'bad'; text = `${q.failed} failed`; icon = 'alert'; }
  else if (q.waiting && (offline || q.paused === 'offline')) { cls = 'wait'; text = `${q.waiting} pending`; icon = 'cloudOff'; }
  else if (q.paused === 'signed-out') { cls = 'wait'; text = `${q.waiting} pending · sign in`; icon = 'alert'; }
  else if (q.waiting) { cls = 'wait'; text = `Uploading ${q.waiting}`; icon = 'upload'; }
  else if (offline) { cls = 'wait'; text = 'Offline'; icon = 'cloudOff'; }
  const failed = q.items.filter((i) => i.status === 'failed'), pending = q.items.filter((i) => i.status !== 'failed');
  return (
    <>
      <button className={`sync ${cls}`} onClick={() => setOpen(true)} aria-live="polite"><Icon n={icon} />{text}</button>
      {open && (
        <Modal title="Uploads" onClose={() => setOpen(false)}>
          {failed.length > 0 && <Section title={`Failed · ${failed.length}`} cls="bad-t">
            {failed.map((it) => (
              <div className="row" key={it.id}>
                <PendingTiny it={it} />
                <span className="grow"><span className="t">{kindLabel(it.kind)} · {fmtBytes(it.bytes)}</span><span className="small bad-t">{it.lastError}</span></span>
                <button className="btn sm" onClick={() => void queue.retry(it.id)}>Retry</button>
                <button className="btn sm ghost" onClick={() => { if (confirmDiscard(it.kind)) void queue.discard(it.id); }}>Discard</button>
              </div>
            ))}
          </Section>}
          {pending.length > 0 && <Section title={`Pending · ${pending.length}`} cls="wait-t">
            {pending.map((it) => (
              <div className="row" key={it.id}>
                <PendingTiny it={it} />
                <span className="grow"><span className="t">{kindLabel(it.kind)} · {fmtBytes(it.bytes)}</span>
                  <span className="small mute">{statusLabel(it)}{it.lastError && it.status !== 'uploading' ? ` · ${it.lastError}` : ''} · saved {fmtWhen(it.createdAt)}</span></span>
              </div>
            ))}
          </Section>}
          {q.recent.length > 0 && <Section title="Uploaded" cls="ok-t">
            {q.recent.slice(0, 8).map((r) => (
              <div className="row" key={r.id}><Icon n="check" className="ok-t" /><span className="grow"><span className="t">{kindLabel(r.kind)}</span><span className="small mute">uploaded {fmtWhen(new Date(r.uploadedAt).toISOString())}</span></span></div>
            ))}
          </Section>}
          {!q.items.length && !q.recent.length && <div className="mute">Nothing waiting. Everything on this device has been uploaded.</div>}
          <div className="mute small">
            Photos and receipts stay on this device, locked to your account, until the server confirms each one.
            On iPhone, keep the app open until they finish: iPhone does not let web apps upload in the background.
          </div>
          {q.waiting > 0 && <div className="acts"><button className="btn" onClick={() => void queue.kick()}>Try now</button></div>}
        </Modal>
      )}
    </>
  );
}
function Section({ title, cls, children }: { title: string; cls: string; children: ReactNode }) {
  return <div><div className={`day ${cls}`}>{title}</div><div className="list">{children}</div></div>;
}
const kindLabel = (k: string) => (k === 'receipt' ? 'Receipt' : 'Photo');
// A plain confirm is fine in the real app (unlike the sandboxed prototype).
const confirmDiscard = (kind: string) => window.confirm(`Discard this ${kindLabel(kind).toLowerCase()} from this device? It has not been uploaded.`);
