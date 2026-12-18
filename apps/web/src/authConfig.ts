import { useEffect, useState } from 'react';
import { api, type AuthConfig } from './api';

const KEY = 'bt.authConfig';
const fallback: AuthConfig = { mode: 'local', deployEnv: 'local', openSignup: true };
let pending: Promise<AuthConfig> | null = null;

function cached(): AuthConfig | null {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null') as AuthConfig | null; } catch { return null; }
}

/** Which sign-in this server uses and where it runs. Remembered for offline starts. */
export function useAuthConfig() {
  const [cfg, setCfg] = useState<AuthConfig | null>(cached);
  useEffect(() => {
    pending ??= api.authConfig().then((c) => { localStorage.setItem(KEY, JSON.stringify(c)); return c; }).catch(() => cached() ?? fallback);
    void pending.then(setCfg);
  }, []);
  return cfg;
}
