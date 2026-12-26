import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/pixelify-sans/600.css';
import './app.css';
import './i18n.js';
import { createHashHistory, createRootRoute, createRoute, createRouter, Navigate, Outlet, RouterProvider, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { ProjectContext, SessionContext, useSession, useWarsha } from './hooks.js';
import { usePrefs } from './prefs.js';
import { AgentDetail } from './screens/AgentDetail.js';
import { AgentForm } from './screens/AgentForm.js';
import { Agents } from './screens/Agents.js';
import { Chat } from './screens/Chat.js';
import { Devices } from './screens/Devices.js';
import { FloorScreen, Home } from './screens/Home.js';
import { Files } from './screens/Files.js';
import { SkillForm, Skills, ToolServerForm } from './screens/Skills.js';
import { Memory } from './screens/Memory.js';
import { TriggerForm, Triggers } from './screens/Triggers.js';
import { More } from './screens/More.js';
import { Onboarding } from './screens/Onboarding.js';
import { Pair } from './screens/Pair.js';
import { People } from './screens/People.js';
import { Previews } from './screens/Previews.js';
import { markUntrusted } from './trust.js';
import { Questions } from './screens/Questions.js';
import { Review } from './screens/Review.js';
import { Settings } from './screens/Settings.js';
import { ServiceForm } from './screens/Services.js';
import { inPhoneApp } from './phone.js';
import { Tasks } from './screens/Tasks.js';
import { activeComputer, forgetComputer, onComputersChanged, openSession, rememberName, sameComputer, servedByRelay, type Computer } from './session.js';
import { Shell } from './Shell.js';
import { useToasts } from './toast.js';
import { Scr } from './ui.js';

function Loading({ text }: { text: string }) {
  return (
    <div className="center">
      <div className="hd note" role="status">
        <Scr status="working" />
        {text}
      </div>
    </div>
  );
}

/** Sends the person to their last project, or to the first-run steps when there is none. */
function Start() {
  const { t } = useTranslation();
  const projects = useWarsha((s) => s.node?.projects);
  const last = usePrefs((s) => s.lastProject);
  if (!projects) return <Loading text={t('conn.loading')} />;
  const open = projects.filter((p) => p.status === 'ready');
  const target = open.find((p) => p.id === last) ?? open[0];
  return target ? <Navigate to="/p/$projectId" params={{ projectId: target.id }} replace /> : <Navigate to="/welcome" replace />;
}

function ProjectLayout() {
  const { t } = useTranslation();
  const { projectId } = useParams({ strict: false });
  const { warsha } = useSession();
  const id = projectId ?? '';
  const summary = useWarsha((s) => s.node?.projects.find((p) => p.id === id));
  const loaded = useWarsha((s) => s.node !== null);
  const state = useWarsha((s) => s.projects[id]);
  const ready = summary?.status === 'ready';
  useEffect(() => {
    if (!ready) return;
    usePrefs.getState().set({ lastProject: id });
    return warsha.watchProject(id);
  }, [warsha, id, ready]);
  const value = useMemo(() => (state && summary ? { id, name: summary.name, state } : null), [id, summary, state]);
  if (loaded && !ready) return <Navigate to="/" replace />;
  if (!value) return <Loading text={t('conn.loading')} />;
  return (
    <ProjectContext value={value}>
      <Shell />
    </ProjectContext>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const child = <P extends string>(path: P, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => projectRoute, path, component });
const startRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Start });
const welcomeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/welcome', component: Onboarding });
const projectRoute = createRoute({ getParentRoute: () => rootRoute, path: '/p/$projectId', component: ProjectLayout });
const routeTree = rootRoute.addChildren([
  startRoute,
  welcomeRoute,
  projectRoute.addChildren([
    child('/', Home),
    child('/floor', FloorScreen),
    child('/chat', Chat),
    child('/chat/$agentId', Chat),
    child('/agents', Agents),
    child('/agents/new', AgentForm),
    child('/agents/$agentId', AgentDetail),
    child('/agents/$agentId/edit', AgentForm),
    child('/tasks', Tasks),
    child('/review', Review),
    child('/review/$taskId', Review),
    child('/questions', Questions),
    child('/previews', Previews),
    child('/files', Files),
    child('/memory', Memory),
    child('/memory/$noteId', Memory),
    child('/triggers', Triggers),
    child('/triggers/new', TriggerForm),
    child('/triggers/$triggerId', Triggers),
    child('/triggers/$triggerId/edit', TriggerForm),
    child('/devices', Devices),
    child('/settings', Settings),
    child('/settings/people', People),
    child('/settings/$section', Settings),
    child('/settings/services/new', ServiceForm),
    child('/settings/skills', Skills),
    child('/settings/skills/new', SkillForm),
    child('/settings/skills/servers/new', ToolServerForm),
    child('/settings/skills/$skillRef', Skills),
    child('/settings/skills/$skillRef/edit', SkillForm),
    child('/settings/services/$serviceId', ServiceForm),
    child('/more', More),
  ]),
]);

const router = createRouter({ routeTree, history: createHashHistory(), defaultNotFoundComponent: () => <Navigate to="/" replace /> });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

function Toasts() {
  const list = useToasts((s) => s.list);
  const drop = useToasts((s) => s.drop);
  return (
    <div className="toasts" aria-live="polite">
      {list.map((toast) => (
        <button key={toast.id} className={toast.kind === 'error' ? 'alert failed' : 'alert'} onClick={() => drop(toast.id)}>
          {toast.text}
        </button>
      ))}
    </div>
  );
}

// The service worker lets the app be installed and receive push notifications. Browsers
// allow it only on a secure origin: this computer, or the network port with its certificate.
// The Android app needs neither: it is installed, and it brings notices itself.
if ('serviceWorker' in navigator && isSecureContext && !inPhoneApp()) {
  navigator.serviceWorker.register('/sw.js').catch((failure: unknown) => {
    // Chromium refuses the worker on a page whose certificate it does not trust.
    if (location.protocol === 'https:' && /SSL|certificate/i.test(failure instanceof Error ? failure.message : String(failure))) markUntrusted();
  });
  // A tapped notification brings the open app to what it was about.
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent<{ type?: string; route?: string }>) => {
    if (event.data.type === 'open' && typeof event.data.route === 'string' && /^\/[\w/-]*$/.test(event.data.route)) location.hash = event.data.route;
  });
}

// A link from `warsha open` carries a one-time code after the #, and a link through a
// relay also the computer's key. A link on the same Wi-Fi may carry the certificate's
// fingerprint for the Android app, which a browser does not need. It is taken out of the address at once, so it is not
// kept in history.
const link = /^#pair=([A-Za-z0-9-]+)(?:&node=([A-Za-z0-9_-]{43})|&ca=[0-9A-F]{64})?$/.exec(location.hash);
const linkCode = link?.[1] ?? null;
const linkNode = link?.[2] ?? null;
if (link) history.replaceState(null, '', location.pathname);

function Root() {
  const { t } = useTranslation();
  const [onRelay, setOnRelay] = useState<boolean | null>(null);
  const [computer, setComputer] = useState<Computer | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    void servedByRelay().then((relay) => {
      setOnRelay(relay);
      if (!linkCode) setComputer(activeComputer(relay));
    });
  }, []);
  useEffect(() => {
    if (onRelay === null) return;
    // Another computer chosen under Devices, or one forgotten.
    return onComputersChanged(() =>
      setComputer((open) => {
        const next = activeComputer(onRelay);
        return sameComputer(open, next) ? open : next;
      }),
    );
  }, [onRelay]);
  const session = useMemo(() => (computer ? openSession(computer) : null), [computer]);
  useEffect(() => {
    if (!session) return;
    const stop = session.client.onStatus((status) => {
      if (status !== 'rejected') return;
      // The node no longer knows this browser: it was revoked, or the node's data is new.
      setNotice(session.client.lastError);
      forgetComputer(session.computer.id);
    });
    // A phone that wakes, or finds its network again, does not wait out the pause between tries.
    const wake = (): void => {
      if (document.visibilityState === 'visible') session.client.wake();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    const named = session.warsha.store.subscribe((state) => {
      if (state.node?.name) rememberName(session.computer.id, state.node.name);
    });
    return () => {
      stop();
      named();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      session.warsha.dispose();
      session.client.close();
    };
  }, [session]);
  if (onRelay === null) return <Loading text={t('conn.loading')} />;
  if (!session) return <Pair initialCode={linkCode} nodeKey={linkNode} onRelay={onRelay} notice={notice} onPaired={setComputer} />;
  return (
    <SessionContext value={session}>
      <RouterProvider router={router} />
      <Toasts />
    </SessionContext>
  );
}

const root = document.getElementById('root');
if (root) createRoot(root).render(<Root />);
