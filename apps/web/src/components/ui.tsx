import { useEffect, useRef, type ReactNode } from 'react';

const P: Record<string, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h14V10', folder: 'M3 6h6l2 2h10v11H3z', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a4 4 0 100-8 4 4 0 000 8z',
  users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M16 3.5a4 4 0 010 7.5M18 15c2.5.5 4 2.5 4 6', plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4', archive: 'M3 4h18v4H3zM5 8v12h14V8M10 12h4', restore: 'M3 12a9 9 0 109-9 9 9 0 00-7 3.4M3 3v4h4',
  x: 'M6 6l12 12M18 6L6 18', chev: 'M9 6l6 6-6 6', back: 'M15 6l-6 6 6 6', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  cloud: 'M7 18a4 4 0 01-.5-8 6 6 0 0111.5 1.5A3.5 3.5 0 0117.5 18z', cloudOff: 'M3 3l18 18M7 18a4 4 0 01-.5-8M10 6.5A6 6 0 0118 11.5a3.5 3.5 0 012.5 5',
  check: 'M5 12l5 5 9-10', alert: 'M12 3l10 18H2zM12 10v4M12 17.5v.5', log: 'M8 3h8v3H8zM6 4.5H5V21h14V4.5h-1M9 11h6M9 15h6M9 19h3',
  out: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10', copy: 'M8 8h12v12H8zM4 16V4h12', upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3', invoice: 'M6 3h9l4 4v14H6zM14 3v5h5M12 11v7M14.5 12.5c-.5-1-1.5-1.5-2.5-1.5-1.4 0-2.5.8-2.5 1.9s1.1 1.6 2.5 1.8 2.5.8 2.5 1.9-1.1 1.9-2.5 1.9c-1 0-2-.5-2.5-1.5',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5', list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  print: 'M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z', doc: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6', more: 'M5 12h.01M12 12h.01M19 12h.01',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14', storage: 'M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01', clip: 'M9 4h6v3H9zM6 5.5H5V21h14V5.5h-1M8.5 13l2.5 2.5 4.5-5', lock: 'M6 11h12v10H6zM8 11V7a4 4 0 018 0v4', paperclip: 'M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L14 7',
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

/** Cents to "$1,234.56". */
export const money = (cents: number | null | undefined) =>
  cents == null ? '—' : (cents / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
/** "$1,234.5" or "1234.50" to cents; null if blank; NaN if unreadable. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[$,\s]/g, '');
  if (!t) return null;
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100);
}
export const centsToInput = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2));

/** Dates as YYYY-MM-DD in local time (what people mean by "today" on a job site). */
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const parseYmd = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const addDays = (s: string, n: number) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const today = () => ymd(new Date());
/** Monday of the week containing the date. */
export const weekStart = (s: string) => { const d = parseYmd(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return ymd(d); };
export const fmtDay = (s: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }) => parseYmd(s).toLocaleDateString(undefined, opts);
export const fmtYmd = (s: string | null) => (s ? fmtDay(s, { month: 'short', day: 'numeric', year: parseYmd(s).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '—');

export function Confirm({ title, children, action, danger, onYes, onClose }: { title: string; children: ReactNode; action: string; danger?: boolean; onYes: () => void; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose}>
      <div>{children}</div>
      <div className="acts"><button className="btn" onClick={onClose} data-autofocus>Cancel</button><button className={`btn ${danger ? 'danger' : 'pri'}`} onClick={onYes}>{action}</button></div>
    </Modal>
  );
}

export const fmtBytes = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
