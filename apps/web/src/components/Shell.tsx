import { useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { BRAND, ROLE_LABEL } from '@jobsite/shared';
import type { Project } from '@jobsite/shared';
import { api } from '../api';
import { queue, useApp, useQueue } from '../state';
import { CapturePicker } from './Capture';
import { fmtWhen, Icon, Modal } from './ui';
import { cacheGet } from '../offline/db';

export function Shell({ children }: { children: ReactNode }) {
  const { me, signOut, can } = useApp();
  const [picker, setPicker] = useState<Project[] | null>(null);
  const nav = [
    { to: '/', label: 'Home', icon: 'home', end: true },
    { to: '/projects', label: 'Projects', icon: 'folder' },
    { to: '/team', label: 'Team', icon: 'users' },
    ...(can('audit.view') ? [{ to: '/activity', label: 'Activity', icon: 'log' }] : []),
  ];
  const openPicker = async () => {
    try { setPicker((await api.projects()).projects); }
    catch { setPicker((await cacheGet<{ projects: Project[] }>('projects:current:'))?.data.projects || []); }
  };
  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="logo"><span className="mark"><svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10M9 20v-6h6v6" /></svg></span>{BRAND.name}</div>
        <div className="co"><span className="av">{initials(me?.company.name)}</span><div><div className="co-n">{me?.company.name}</div><div className="co-r">{me && ROLE_LABEL[me.role]}</div></div></div>
        {nav.map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `nav ${isActive ? 'on' : ''}`}><Icon n={n.icon} />{n.label}</NavLink>)}
        <div className="side-foot">
          <div>{me?.user.name}</div>
          <button className="nav" onClick={() => void signOut()}><Icon n="out" />Sign out</button>
        </div>
      </nav>
      <div className="main">
        <header className="top">
          <span className="top-brand only-m"><span className="mark sm"><svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10M9 20v-6h6v6" /></svg></span>{me?.company.name}</span>
          <span className="sp" />
          <SyncBadge />
          <button className="btn ghost only-m" onClick={() => void signOut()} aria-label="Sign out"><Icon n="out" /></button>
        </header>
        <main className="content" id="content"><div className="wrap">{children}</div></main>
        <nav className="tabbar" aria-label="Main">
          {nav.slice(0, 2).map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => `tab ${isActive ? 'on' : ''}`}><Icon n={n.icon} />{n.label}</NavLink>)}
          {can('photo.add') ? <button className="tab big" onClick={() => void openPicker()}><span className="b"><Icon n="camera" /></span>Photo</button> : <span />}
          {nav.slice(2, 4).map((n) => <NavLink key={n.to} to={n.to} className={({ isActive }) => `tab ${isActive ? 'on' : ''}`}><Icon n={n.icon} />{n.label}</NavLink>)}
        </nav>
      </div>
      {picker && <CapturePicker projects={picker} onClose={() => setPicker(null)} />}
    </div>
  );
}

const initials = (s?: string) => (s || '').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Always-visible answer to "did my photos make it?" */
export function SyncBadge() {
  const q = useQueue();
  const { offline } = useApp();
  const [open, setOpen] = useState(false);
  let cls = 'ok', text = 'All uploaded', icon = 'cloud';
  if (q.failed) { cls = 'bad'; text = `${q.failed} need attention`; icon = 'alert'; }
  else if (q.waiting && (offline || q.paused === 'offline')) { cls = 'wait'; text = `${q.waiting} waiting · offline`; icon = 'cloudOff'; }
  else if (q.paused === 'signed-out') { cls = 'wait'; text = `${q.waiting} waiting · sign in`; icon = 'alert'; }
  else if (q.waiting) { cls = 'wait'; text = `Uploading ${q.waiting}`; icon = 'upload'; }
  else if (offline) { cls = 'wait'; text = 'Offline'; icon = 'cloudOff'; }
  return (
    <>
      <button className={`sync ${cls}`} onClick={() => setOpen(true)} aria-live="polite"><Icon n={icon} />{text}</button>
      {open && (
        <Modal title="Uploads" onClose={() => setOpen(false)}>
          {!q.items.length && <div className="mute">Everything on this device has been uploaded.</div>}
          <div className="list">
            {q.items.map((it) => (
              <div className="row" key={it.id}>
                <span className="thumb tiny"><img src={URL.createObjectURL(it.thumb)} alt="" onLoad={(e) => URL.revokeObjectURL((e.target as HTMLImageElement).src)} /></span>
                <span className="grow"><span className="t">{it.meta.caption || it.meta.tag}</span>
                  <span className={`small ${it.status === 'failed' ? 'bad-t' : 'mute'}`}>{it.status === 'uploading' ? 'Uploading now' : it.status === 'failed' ? it.lastError : it.lastError ? `${it.lastError}` : 'Waiting'} · saved {fmtWhen(it.createdAt)}</span></span>
                {it.status === 'failed' && <><button className="btn sm" onClick={() => void queue.retry(it.id)}>Retry</button><button className="btn sm ghost" onClick={() => { if (confirmDiscard()) void queue.discard(it.id); }}>Discard</button></>}
              </div>
            ))}
          </div>
          <div className="mute small">Photos are kept on this device until the server confirms each one. On iPhone, keep the app open to upload.</div>
          {q.waiting > 0 && <div className="acts"><button className="btn" onClick={() => void queue.kick()}>Try now</button></div>}
        </Modal>
      )}
    </>
  );
}
// A plain confirm is fine in the real app (unlike the sandboxed prototype).
const confirmDiscard = () => window.confirm('Discard this photo from this device? It has not been uploaded.');
