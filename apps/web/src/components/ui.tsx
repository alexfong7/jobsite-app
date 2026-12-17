import { useEffect, useRef, type ReactNode } from 'react';

const P: Record<string, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', folder: 'M3 6h6l2 2h10v11H3z', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 100-8 4 4 0 000 8z',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 010 7.5M18 15c2.5.5 4 2.5 4 6', plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4', archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4', restore: 'M3 12a9 9 0 109-9 9 9 0 00-7 3.4M3 3v4h4',
  x: 'M6 6l12 12M18 6L6 18', chev: 'M9 6l6 6-6 6', back: 'M15 6l-6 6 6 6', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  cloud: 'M7 18a4 4 0 01-.5-8 6 6 0 0111.5 1.5A3.5 3.5 0 0117.5 18z', cloudOff: 'M3 3l18 18M7 18a4 4 0 01-.5-8M10 6.5A6 6 0 0118 11.5a3.5 3.5 0 012.5 5',
  check: 'M5 12l5 5 9-10', alert: 'M12 3l10 18H2zM12 10v4M12 17.5v.5', log: 'M8 3h8v3H8zM6 4.5H5V21h14V4.5h-1M9 11h6M9 15h6M9 19h3',
  out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10', copy: 'M8 8h12v12H8zM4 16V4h12', upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
};
export function Icon({ n, className = '' }: { n: keyof typeof P | string; className?: string }) {
  return <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden="true"><path d={P[n] || ''} /></svg>;
}

export function Modal({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus() ?? ref.current?.querySelector<HTMLElement>('.modal-x')?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('keydown', k); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="ov" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} ref={ref}>
        <div className="modal-hd"><h2 className="h2">{title}</h2><span className="sp" /><button className="btn ghost modal-x" onClick={onClose} aria-label="Close"><Icon n="x" /></button></div>
        {children}
      </div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon n={icon} /><b>{title}</b>{children && <div>{children}</div>}</div>;
}

export function Field({ label, children, full, hint }: { label: string; children: ReactNode; full?: boolean; hint?: string }) {
  return <label className={`f ${full ? 'full' : ''}`}>{label}{children}{hint && <span className="hint">{hint}</span>}</label>;
}

export const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '—');
export const fmtWhen = (iso: string) => {
  const d = new Date(iso), mins = (Date.now() - d.getTime()) / 60000;
  if (mins < -1) { // in the future
    const ahead = -mins;
    if (ahead < 60) return `in ${Math.ceil(ahead)} min`;
    if (ahead < 48 * 60) return `in ${Math.round(ahead / 60)} h`;
    return `in ${Math.round(ahead / 1440)} days`;
  }
  if (mins < 1) return 'just now';
  if (mins < 60) return `${Math.floor(mins)} min ago`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)} h ago`;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
