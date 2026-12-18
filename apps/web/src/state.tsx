import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Me, Permission } from '@jobsite/shared';
import { api, ApiError, uploadQueued } from './api';
import { cacheClear, cacheGet, cacheSet } from './offline/db';
import { UploadQueue, type QueueState } from './offline/sync';
import { lock, unlock } from './offline/vault';

export const queue = new UploadQueue(uploadQueued);
// Wake the queue whenever there is a chance it can make progress.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void queue.kick());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void queue.kick(); });
}

interface Ctx {
  me: Me | null;
  loading: boolean;
  offline: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  can: (p: Permission) => boolean;
  toast: (msg: string, action?: { label: string; run: () => void }) => void;
}
const C = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(C);

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [t, setT] = useState<{ msg: string; action?: { label: string; run: () => void }; id: number } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const m = await api.me();
      // A different person (or company) on this device: drop the previous person's cached lists.
      const prev = await cacheGet<Me>('me');
      if (prev && (prev.data.user.id !== m.user.id || prev.data.company.id !== m.company.id)) await cacheClear();
      if (m.deviceKey) await unlock(m.user.id, m.company.id, { id: m.deviceKeyId ?? 'k1', key: m.deviceKey, previous: m.deviceKeysPrevious });
      const { deviceKey: _k, deviceKeysPrevious: _p, ...safe } = m; // keys are never written to the cache
      setMe(m); await cacheSet('me', safe);
      queue.setSession({ userId: m.user.id, companyId: m.company.id });
    } catch (e) {
      // No signal: open with the last known account so capture still works.
      if (e instanceof ApiError && e.status === 0) {
        const c = await cacheGet<Me>('me');
        if (c) { setMe(c.data); queue.setSession({ userId: c.data.user.id, companyId: c.data.company.id }); }
      } else { setMe(null); queue.setSession(null); }
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const on = () => { setOffline(false); void refresh(); }, off = () => setOffline(true);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, [refresh]);

  /*
   * Captures still waiting stay on the device, encrypted. Removing the key makes them unreadable
   * here until the same person signs in again, when they unlock and upload.
   */
  const signOut = useCallback(async () => {
    const r = await api.logout().catch(() => null);
    await lock();
    await cacheClear();
    setMe(null); queue.setSession(null);
    // Managed sign-in: also end the provider's session, so the next person on this phone must sign in as themselves.
    if (r?.redirect) location.assign(r.redirect);
  }, []);

  const toast = useCallback((msg: string, action?: { label: string; run: () => void }) => setT({ msg, action, id: Date.now() }), []);
  useEffect(() => { if (!t) return; const h = setTimeout(() => setT(null), t.action ? 6000 : 3500); return () => clearTimeout(h); }, [t]);

  const value = useMemo<Ctx>(() => ({ me, loading, offline, refresh, signOut, toast, can: (p) => Boolean(me?.permissions?.includes(p)) }), [me, loading, offline, refresh, signOut, toast]);
  return (
    <C.Provider value={value}>
      {children}
      {t && <div className="toast" role="status">{t.msg}{t.action && <button className="lnk" onClick={() => { t.action!.run(); setT(null); }}>{t.action.label}</button>}</div>}
    </C.Provider>
  );
}

export function useQueue() {
  const [s, setS] = useState<QueueState>({ waiting: 0, uploading: false, failed: 0, paused: null, items: [], recent: [] });
  useEffect(() => queue.subscribe(setS), []);
  return s;
}

/** Load-and-cache helper: shows last-known data offline, refreshes when online. */
export function useCached<T>(key: string, load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const reload = useCallback(async () => {
    try { const d = await load(); setData(d); setStale(false); setError(null); await cacheSet(key, d); }
    catch (e) {
      const c = await cacheGet<T>(key);
      if (c) { setData(c.data); setStale(true); }
      setError(e instanceof ApiError ? e.message : 'Could not load');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, stale, reload, setData };
}
