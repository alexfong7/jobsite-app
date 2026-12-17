import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { BRAND, ROLE_LABEL, type Role } from '@jobsite/shared';
import { api, ApiError } from '../api';
import { Field } from '../components/ui';
import { useApp } from '../state';

function Frame({ title, children, foot }: { title: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="logo dark"><span className="mark"><svg viewBox="0 0 24 24"><path d="M4 20V10l8-6 8 6v10M9 20v-6h6v6" /></svg></span>{BRAND.name}</div>
        <h1 className="h1">{title}</h1>
        {children}
        {foot && <div className="auth-foot">{foot}</div>}
      </div>
    </div>
  );
}

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try { await fn(); } catch (x) { setErr(x instanceof ApiError ? x.message : 'Something went wrong'); } finally { setBusy(false); }
  };
  return { busy, err, submit };
}

export function Login() {
  const { refresh } = useApp(); const nav = useNavigate();
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const s = useSubmit(async () => { await api.login({ email, password }); await refresh(); nav('/'); });
  return (
    <Frame title="Sign in" foot={<>New here? <Link to="/signup">Create your company account</Link></>}>
      <form onSubmit={s.submit} className="stack">
        <Field label="Email"><input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password"><input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {s.err && <div className="err" role="alert">{s.err}</div>}
        <button className="btn pri" disabled={s.busy}>{s.busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </Frame>
  );
}

export function Signup() {
  const { refresh } = useApp(); const nav = useNavigate();
  const [f, setF] = useState({ companyName: '', companyKind: 'general_contractor', name: '', email: '', password: '', plan: 'team' });
  const [plans, setPlans] = useState<{ id: string; name: string; priceCents: number; maxUsers: number; storageBytes: number }[]>([]);
  useEffect(() => { void api.publicPlans().then((r) => setPlans(r.plans)).catch(() => {}); }, []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const s = useSubmit(async () => { await api.signup(f); await refresh(); nav('/'); });
  return (
    <Frame title="Create your company" foot={<>Already have an account? <Link to="/login">Sign in</Link></>}>
      <form onSubmit={s.submit} className="stack">
        <Field label="Company name"><input id="companyName" required minLength={2} value={f.companyName} onChange={set('companyName')} placeholder="e.g. Ridgeline Builders" /></Field>
        <Field label="Type of business">
          <select id="companyKind" value={f.companyKind} onChange={set('companyKind')}>
            <option value="general_contractor">General contractor</option><option value="builder">Residential builder</option><option value="subcontractor">Specialty subcontractor</option>
          </select>
        </Field>
        {plans.length > 0 && (
          <fieldset className="plan-pick">
            <legend className="lbl">Plan <span className="mute small">(no payment is taken in this test version)</span></legend>
            {plans.map((p) => (
              <label key={p.id} className={`plan-opt ${f.plan === p.id ? 'on' : ''}`}>
                <input type="radio" name="plan" value={p.id} checked={f.plan === p.id} onChange={set('plan')} />
                <b>{p.name}</b><span className="small">${(p.priceCents / 100).toFixed(0)}/mo · {p.maxUsers === 1 ? '1 user' : `up to ${p.maxUsers} users`} · {Math.round(p.storageBytes / 1e9)} GB</span>
              </label>
            ))}
          </fieldset>
        )}
        <Field label="Your name"><input id="name" required autoComplete="name" value={f.name} onChange={set('name')} /></Field>
        <Field label="Email"><input id="email" type="email" required autoComplete="username" value={f.email} onChange={set('email')} /></Field>
        <Field label="Password" hint="At least 10 characters. A short phrase is easiest to remember."><input id="password" type="password" required minLength={10} autoComplete="new-password" value={f.password} onChange={set('password')} /></Field>
        {s.err && <div className="err" role="alert">{s.err}</div>}
        <button className="btn pri" disabled={s.busy}>{s.busy ? 'Creating…' : 'Create account'}</button>
        <div className="mute small">You will be the owner. Invite your office and field crew after.</div>
      </form>
    </Frame>
  );
}

export function Join() {
  const { refresh } = useApp(); const nav = useNavigate();
  const token = decodeURIComponent(location.hash.slice(1));
  const [inv, setInv] = useState<{ email: string; role: string; company: string; hasAccount: boolean } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const [name, setName] = useState(''); const [password, setPassword] = useState('');
  useEffect(() => { api.lookupInvite(token).then(setInv, (e) => setBad(e.message)); }, [token]);
  const s = useSubmit(async () => { await api.acceptInvite({ token, name: name || inv?.email, password }); history.replaceState(null, '', '/join'); await refresh(); nav('/'); });
  if (bad) return <Frame title="Invite not valid"><p>{bad}</p><Link to="/login">Go to sign in</Link></Frame>;
  if (!inv) return <Frame title="Checking invite…"><p className="mute">One moment.</p></Frame>;
  return (
    <Frame title={`Join ${inv.company}`}>
      <p>You are invited as <b>{ROLE_LABEL[inv.role as Role]}</b> with {inv.email}.</p>
      <form onSubmit={s.submit} className="stack">
        {!inv.hasAccount && <Field label="Your name"><input id="name" required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>}
        <Field label={inv.hasAccount ? 'Your existing password' : 'Choose a password'} hint={inv.hasAccount ? undefined : 'At least 10 characters.'}>
          <input id="password" type="password" required minLength={inv.hasAccount ? 1 : 10} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={inv.hasAccount ? 'current-password' : 'new-password'} />
        </Field>
        {s.err && <div className="err" role="alert">{s.err}</div>}
        <button className="btn pri" disabled={s.busy}>Join team</button>
      </form>
    </Frame>
  );
}
