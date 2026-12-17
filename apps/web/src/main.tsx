import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import './styles.css';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import { Shell } from './components/Shell';
import { Join, Login, Signup } from './pages/Auth';
import { ProjectPage } from './pages/ProjectPage';
import { Home, Projects } from './pages/Projects';
import { Activity, Team } from './pages/Team';
import { AppProvider, useApp } from './state';

registerSW({ immediate: true });

function Authed({ children }: { children: ReactNode }) {
  const { me, loading } = useApp();
  if (loading) return <div className="boot">Loading…</div>;
  if (!me) return <Navigate to="/login" replace />;
  return <Shell>{children}</Shell>;
}
function Guest({ children }: { children: ReactNode }) {
  const { me, loading } = useApp();
  if (loading) return <div className="boot">Loading…</div>;
  return me ? <Navigate to="/" replace /> : <>{children}</>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Guest><Login /></Guest>} />
          <Route path="/signup" element={<Guest><Signup /></Guest>} />
          <Route path="/join" element={<Join />} />
          <Route path="/" element={<Authed><Home /></Authed>} />
          <Route path="/projects" element={<Authed><Projects /></Authed>} />
          <Route path="/projects/:id" element={<Authed><ProjectPage /></Authed>} />
          <Route path="/team" element={<Authed><Team /></Authed>} />
          <Route path="/activity" element={<Authed><Activity /></Authed>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AppProvider>
  </StrictMode>,
);
