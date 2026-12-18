import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { Shell } from './components/Shell';
import { Join, Login, Signup, Welcome } from './pages/Auth';
import { useAuthConfig } from './authConfig';
import { ProjectPage } from './pages/ProjectPage';
import { Home, Projects } from './pages/Projects';
import { Activity, Team } from './pages/Team';
import { Invoices, InvoicesPrint } from './pages/Invoices';
import { StoragePage } from './pages/Storage';
import { Receipts, ReceiptsPrint } from './pages/Receipts';
import { LookaheadPrint, Schedule } from './pages/Schedule';
import { AppProvider, useApp } from './state';

registerSW({ immediate: true });

function Authed({ children }: { children: ReactNode }) {
  const { me, loading } = useApp();
  if (loading) return <div className="boot">Loading…</div>;
  if (!me) return <Navigate to="/login" replace />;
  return <Shell>{children}</Shell>;
}
/** Print pages: signed in, but without the app frame. */
function Bare({ children }: { children: ReactNode }) {
  const { me, loading } = useApp();
  if (loading) return <div className="boot">Loading…</div>;
  if (!me) return <Navigate to="/login" replace />;
  return <>{children}</>;
}
function Guest({ children }: { children: ReactNode }) {
  const { me, loading } = useApp();
  if (loading) return <div className="boot">Loading…</div>;
  return me ? <Navigate to="/" replace /> : <>{children}</>;
}

/** Staging is labelled on every screen so test data is never mistaken for real records. */
function EnvStrip() {
  const cfg = useAuthConfig();
  const staging = cfg?.deployEnv === 'staging';
  useEffect(() => { document.documentElement.classList.toggle('env-staging', staging); }, [staging]);
  return cfg?.deployEnv === 'staging' ? <div className="env-strip" role="note">Staging · test data only</div> : null;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <EnvStrip />
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Guest><Login /></Guest>} />
          <Route path="/signup" element={<Guest><Signup /></Guest>} />
          <Route path="/join" element={<Join />} />
          <Route path="/welcome" element={<Guest><Welcome /></Guest>} />
          <Route path="/" element={<Authed><Home /></Authed>} />
          <Route path="/projects" element={<Authed><Projects /></Authed>} />
          <Route path="/projects/:id" element={<Authed><ProjectPage /></Authed>} />
          <Route path="/team" element={<Authed><Team /></Authed>} />
          <Route path="/activity" element={<Authed><Activity /></Authed>} />
          <Route path="/schedule" element={<Authed><Schedule /></Authed>} />
          <Route path="/receipts" element={<Authed><Receipts /></Authed>} />
          <Route path="/invoices" element={<Authed><Invoices /></Authed>} />
          <Route path="/storage" element={<Authed><StoragePage /></Authed>} />
          <Route path="/print/receipts" element={<Bare><ReceiptsPrint /></Bare>} />
          <Route path="/print/invoices" element={<Bare><InvoicesPrint /></Bare>} />
          <Route path="/print/lookahead" element={<Bare><LookaheadPrint /></Bare>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AppProvider>
  </StrictMode>,
);
