// App shell: hash routes, top bar with the demo user switcher, case navigation and the
// historical-version banner. Routes:
//   #/                         case list
//   #/new                      new case
//   #/case/<slug>/<tab>[/<q>]  reference case
//   #/local/<id>/<tab>[/<q>]   case created in this browser

import { useCallback, useEffect, useRef, useState } from 'react';
import { DEMO_USERS } from '../engine/review/events';
import { ROLE_LABELS, canSee } from '../engine/security/access';
import { fmtDate } from '../engine/util/dates';
import type { User } from '../engine/types';
import { type CaseRef, WorkspaceProvider, useCurrentUser, useWorkspaceState } from './workspace';
import { FillGapsProvider } from './ai/FillGaps';
import { SecondReadingProvider } from './ai/SecondReading';
import { DocViewer } from './DocViewer';
import { STORE_BLOCKED, STORE_READY } from './store';
import { Home } from './views/Home';
import { NewCase } from './views/NewCase';
import { Overview } from './views/Overview';
import { Documents } from './views/Documents';
import { Ask } from './views/Ask';
import { Fields } from './views/Fields';
import { Calculations } from './views/Calculations';
import { Policy } from './views/Policy';
import { RedFlags } from './views/RedFlags';
import { Exceptions } from './views/Exceptions';
import { Note } from './views/Note';
import { Audit } from './views/Audit';
import { Queue } from './views/Queue';
import { reviewQueue } from '../engine/review/queue';

function useHash(): [string, (h: string) => void] {
  const [hash, setHash] = useState(() => window.location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = useCallback((h: string) => {
    if (window.location.hash !== h) window.location.hash = h;
    else setHash(h);
  }, []);
  return [hash, go];
}

type Route = { view: 'home' } | { view: 'new' } | { view: 'case'; ref: CaseRef; tab: string; q?: string };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (parts[0] === 'new') return { view: 'new' };
  if ((parts[0] === 'case' || parts[0] === 'local') && parts[1]) {
    const ref: CaseRef = parts[0] === 'case' ? { kind: 'reference', slug: parts[1] } : { kind: 'local', caseId: parts[1] };
    return { view: 'case', ref, tab: parts[2] || 'overview', q: parts.slice(3).join('/') || undefined };
  }
  return { view: 'home' };
}

const TABS: [string, string][] = [
  ['overview', 'Overview'],
  ['documents', 'Documents'],
  ['queue', 'Review queue'],
  ['ask', 'Ask the documents'],
  ['fields', 'Extracted fields'],
  ['calculations', 'Calculations'],
  ['redflags', 'Red flags'],
  ['policy', 'Policy checks'],
  ['exceptions', 'Exceptions'],
  ['note', 'IC note'],
  ['audit', 'Audit trail'],
];

/** The side menu in the order the work is done: the summary, the review steps, then the tools. */
const STEPS: [string, string][] = [
  ['documents', 'Documents'],
  ['queue', 'Review queue'],
  ['fields', 'Extracted fields'],
  ['exceptions', 'Exceptions'],
  ['calculations', 'Calculations'],
  ['redflags', 'Red flags'],
  ['policy', 'Policy checks'],
  ['note', 'IC note'],
];
const TOOLS: [string, string][] = [
  ['ask', 'Ask the documents'],
  ['audit', 'Audit trail'],
];
const NOTE_STATE: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', approved: 'Approved', returned: 'Returned' };

const MENU_KEY = 'veriipo.menu';

/** How a step of the folded menu is named, to the eye (on hover) and to a screen reader: its number, name and what is left to look at. */
function railLabel(i: number, label: string, open?: string | number | null): string {
  return open ? `Step ${i + 1}, ${label}: ${open} to look at` : `Step ${i + 1}, ${label}`;
}
/** Whether the case menu is folded to a strip of step numbers, remembered in this browser. */
function useMenuHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(MENU_KEY) === 'hidden';
    } catch {
      return false;
    }
  });
  const set = useCallback((v: boolean) => {
    setHidden(v);
    try {
      if (v) localStorage.setItem(MENU_KEY, 'hidden');
      else localStorage.removeItem(MENU_KEY);
    } catch {
      // the choice then lasts until the page is reloaded
    }
  }, []);
  return [hidden, set];
}

function UserSwitch({ user, setUser }: { user: User; setUser: (id: string) => void }) {
  return (
    <label className="user-switch">
      <span className="muted small">Signed in as</span>
      <select value={user.id} onChange={(e) => setUser(e.target.value)} aria-label="Demo user">
        {DEMO_USERS.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}: {ROLE_LABELS[u.role]}
          </option>
        ))}
      </select>
    </label>
  );
}

function CaseShell({ route, user, nav }: { route: Extract<Route, { view: 'case' }>; user: User; nav: (h: string) => void }) {
  const { ws, error, loading } = useWorkspaceState(route.ref, user);
  const [menuHidden, setMenuHidden] = useMenuHidden();
  const base = route.ref.kind === 'reference' ? `#/case/${route.ref.slug}` : `#/local/${route.ref.caseId}`;
  const go = useCallback((tab: string, q?: string) => nav(`${base}/${tab}${q ? `/${encodeURIComponent(q)}` : ''}`), [base, nav]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.tab]);
  // The page viewer belongs to the screen it was opened from: moving to another screen (a link,
  // the browser's Back button) closes it instead of leaving it over the new screen.
  const closeViewer = useRef<(() => void) | null>(null);
  closeViewer.current = ws?.closeViewer ?? null;
  useEffect(() => {
    closeViewer.current?.();
  }, [route.tab, route.q]);

  if (error)
    return (
      <div className="page">
        <p className="error">{error}</p>
        <button type="button" className="btn" onClick={() => nav('#/')}>
          Back to cases
        </button>
      </div>
    );
  if (loading || !ws) return <div className="page muted">Loading the case and recomputing from its events...</div>;

  const r = ws.result;
  const issuer = String(r.fields['issuer.name']?.value ?? r.data.title);
  const badge: Record<string, string | null> = {
    // the same fields as "Needs attention" on the Extracted fields screen
    fields: String(r.stats.conflictsOpen + r.stats.missingCritical + r.stats.missingNonCritical + r.stats.lowConfidence || '') || null,
    exceptions: String(r.stats.exceptionsOpen || '') || null,
    policy: canSee(user.role, 'CONFIDENTIAL') ? String(r.policy.records.filter((x) => x.status === 'fail' || x.status === 'manual-review').length || '') || null : null,
    redflags: String(r.redFlags.filter((x) => x.status === 'flag').length || '') || null,
    documents: String(r.docs.filter((d) => d.docType === 'PUBLIC_SNAPSHOT' && d.approvalStatus === 'pending').length || '') || null,
    // the rows the person signed in can decide
    queue: String(reviewQueue(r, user.role).open.length || '') || null,
  };
  const tab = TABS.some(([k]) => k === route.tab) ? route.tab : 'overview';
  const view = {
    overview: <Overview go={go} />,
    documents: <Documents />,
    // a new person signed in gets their own clock, reason and count
    queue: <Queue key={`${r.data.caseId}.${user.id}`} go={go} />,
    ask: <Ask />,
    fields: <Fields key={route.q ?? ''} initial={route.q} />,
    calculations: <Calculations key={route.q ?? ''} initial={route.q} />,
    redflags: <RedFlags />,
    policy: <Policy key={route.q ?? ''} initial={route.q} />,
    exceptions: <Exceptions key={route.q ?? ''} initial={route.q} go={go} />,
    note: <Note />,
    audit: <Audit />,
  }[tab];

  return (
    <WorkspaceProvider value={ws}>
      <FillGapsProvider>
      <SecondReadingProvider>
        <div className={`case${menuHidden ? ' menu-hidden' : ''}`}>
          {menuHidden ? (
            <nav className="side side-rail" aria-label="Case steps">
              <button type="button" className="rail-toggle" onClick={() => setMenuHidden(false)} title="Show the menu" aria-label="Show the menu">
                ›
              </button>
              <a href={`${base}/overview`} className={`rail-link rail-word ${tab === 'overview' ? 'on' : ''}`} title="Overview and next step" aria-label="Overview and next step">
                Home
              </a>
              {STEPS.map(([k, label], i) => (
                <a key={k} href={`${base}/${k}`} className={`rail-link ${tab === k ? 'on' : ''}`} title={railLabel(i, label, badge[k])} aria-label={railLabel(i, label, badge[k])}>
                  {i + 1}
                  {badge[k] ? <span className="rail-badge">{badge[k]}</span> : null}
                </a>
              ))}
              {TOOLS.map(([k, label]) => (
                <a key={k} href={`${base}/${k}`} className={`rail-link rail-word ${tab === k ? 'on' : ''}`} title={label} aria-label={label}>
                  {label.split(' ')[0]}
                </a>
              ))}
            </nav>
          ) : (
          <nav className="side">
            <button type="button" className="side-hide" onClick={() => setMenuHidden(true)} title="Fold the menu to a strip of step numbers, to give the page more room">
              ‹ Hide menu
            </button>
            <div className="side-case">
              <div className="side-title">{issuer}</div>
              <div className="muted small">As of {fmtDate(r.params.appraisalDate)}</div>
              <div className="muted small">Version {r.version}</div>
            </div>
            <a href={`${base}/overview`} className={`side-link ${tab === 'overview' ? 'on' : ''}`}>
              <span>Overview and next step</span>
            </a>
            <div className="side-group">Review steps</div>
            {STEPS.map(([k, label], i) => (
              <a key={k} href={`${base}/${k}`} className={`side-link ${tab === k ? 'on' : ''}`} title={badge[k] ? `${badge[k]} to look at` : undefined}>
                <span>
                  <span className="side-num">{i + 1}</span>
                  {label}
                </span>
                {badge[k] ? <span className="badge">{badge[k]}</span> : k === 'note' ? <span className="side-state">{NOTE_STATE[r.state.note.status] ?? ''}</span> : null}
              </a>
            ))}
            <div className="side-group">Tools</div>
            {TOOLS.map(([k, label]) => (
              <a key={k} href={`${base}/${k}`} className={`side-link ${tab === k ? 'on' : ''}`}>
                <span>{label}</span>
              </a>
            ))}
            <a href="#/" className="side-link side-back">
              All cases
            </a>
          </nav>
          )}
          <main className="main">
            {ws.logBroken && (
              <div className="banner banner-bad">
                <strong>The review log of this case does not match its stored hashes.</strong> Event {ws.chain?.brokenAt} was changed, or an event before it was removed, after it was recorded. Nothing more can be recorded on this case, and only the audit files can be exported, until Internal Audit has checked the log.{' '}
                <a href={`${base}/audit`}>Audit trail</a>
              </div>
            )}
            {ws.earlier.length > 0 && (
              <div className="banner banner-warn">
                <strong>This reference case has been updated since review actions were recorded on it in this browser.</strong> The {ws.earlier.length === 1 ? 'earlier action was' : `${ws.earlier.length} earlier actions were`} made on the old copy of the case, so {ws.earlier.length === 1 ? 'it is' : 'they are'} not applied here and the case is shown as published. Nothing new can be recorded until {ws.earlier.length === 1 ? 'it is' : 'they are'} cleared.{' '}
                {user.role !== 'viewer' && user.role !== 'auditor' ? (
                  <button type="button" className="btn-small" onClick={() => void ws.reset()}>
                    Clear the earlier {ws.earlier.length === 1 ? 'action' : 'actions'}
                  </button>
                ) : (
                  <span>An analyst, reviewer or approver can clear {ws.earlier.length === 1 ? 'it' : 'them'}.</span>
                )}
              </div>
            )}
            {ws.asOfVersion !== null && (
              <div className="banner banner-info history">
                Viewing case version {ws.asOfVersion} of {ws.latest.version} (read only). Values, checks and the note are recomputed from the events up to that version.{' '}
                <button type="button" className="btn-small" onClick={() => ws.setAsOfVersion(null)}>
                  Back to the latest version
                </button>
              </div>
            )}
            {view}
          </main>
        </div>
        <DocViewer />
      </SecondReadingProvider>
      </FillGapsProvider>
    </WorkspaceProvider>
  );
}

function useStoreBlocked(): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const on = () => setBlocked(true);
    const off = () => setBlocked(false);
    window.addEventListener(STORE_BLOCKED, on);
    window.addEventListener(STORE_READY, off);
    return () => {
      window.removeEventListener(STORE_BLOCKED, on);
      window.removeEventListener(STORE_READY, off);
    };
  }, []);
  return blocked;
}

export function App() {
  const [hash, nav] = useHash();
  const [user, setUser] = useCurrentUser();
  const blocked = useStoreBlocked();
  const route = parse(hash);
  return (
    <div className="app">
      <header className="top">
        <a href="#/" className="brand">
          VeriIPO
        </a>
        <span className="top-sub muted small">IPO Workings and IC notes, with a source page for every fact</span>
        <span className="spacer" />
        <UserSwitch user={user} setUser={setUser} />
      </header>
      <div className="narrow-note" role="note">
        VeriIPO is laid out for a PC screen at least 1280 pixels wide. Widen the window, or zoom the browser out (Ctrl or Cmd and the minus key), to see every column.
      </div>
      {blocked && (
        <div className="banner banner-warn">
          VeriIPO has been updated, and another tab still has the earlier version open. Close or reload that tab; this one continues on its own once it is closed.
        </div>
      )}
      {route.view === 'home' && <Home user={user} open={nav} create={() => nav('#/new')} />}
      {route.view === 'new' && <NewCase user={user} onCreated={(id) => nav(`#/local/${id}/overview`)} onCancel={() => nav('#/')} />}
      {route.view === 'case' && <CaseShell key={route.ref.kind === 'reference' ? route.ref.slug : route.ref.caseId} route={route} user={user} nav={nav} />}
    </div>
  );
}
