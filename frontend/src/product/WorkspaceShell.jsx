import { BookOpen, ChevronDown, CircleHelp, ClipboardList, CreditCard, FileText, FolderOpen, KeyRound, LayoutDashboard, LogOut, Mail, Menu, Plus, Sparkles, Star, UserRound, UsersRound, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { planName } from '../content/plans.js';
import ProviderLink from '../ProviderLink.jsx';
import { productApi, useProductAction } from './api';
import { ProductBrand, ProductNotice } from './components';
import { closeWorkspaceUserJot, useWorkspaceUserJot, WorkspaceUserJotProvider } from './WorkspaceUserJot';
import './workspace-shell.css';

const accountLinks = [
  { label: 'Linked emails', to: '/app/account/emails', icon: Mail },
  { label: 'Team', to: '/app/account/team', icon: UsersRound },
  { label: 'My account', to: '/app/account/profile', icon: UserRound },
  { label: 'Billing & usage', to: '/app/billing', icon: CreditCard },
  { label: 'API keys', to: '/app/api-keys', icon: KeyRound, ownerOnly: true },
];

function WorkspaceNavigation({ session, forms, onNavigate, onSwitch, onSignOut, busy }) {
  const { pathname } = useLocation();
  const support = useWorkspaceUserJot();
  const formsGroup = useRef(null);
  const currentForm = useRef(null);
  const accountGroup = useRef(null);
  const { user, workspace, workspaces } = session;
  const used = workspace.submissionsUsed ?? 0;
  const limit = workspace.submissionLimit;
  const route = pathname.replace(/\/+$/, '');
  const formRoute = route === '/app/forms' || route.startsWith('/app/forms/');
  const [, , , activeFormId, activeFormTab] = formRoute ? route.split('/') : [];
  const setupRoute = activeFormTab !== 'submissions'
    && (!workspace.canManageForms || !['settings', 'integrations'].includes(activeFormTab));
  const accountRoute = route.startsWith('/app/account/') || accountLinks.some(({ to }) => to === route);
  const quickForms = [...forms.filter(form => form.starred), ...forms.filter(form => !form.starred)];
  const owner = workspace.role === 'owner';
  const shortName = user.name || user.email;

  useEffect(() => {
    if (formRoute) formsGroup.current.open = true;
    if (currentForm.current) currentForm.current.open = true;
    if (accountRoute) accountGroup.current.open = true;
  }, [route, formRoute, accountRoute]);

  function navLink({ label, to, icon: Icon, exact = true }) {
    return <NavLink end={exact} className="product-nav-link" key={to} to={to} onClick={onNavigate}><Icon size={17} aria-hidden="true" /><span>{label}</span></NavLink>;
  }

  return (
    <>
      <div className="workspace-navigation-top">
        <ProductBrand />
        <span className="workspace-plan-badge">{planName(workspace.plan)}</span>
      </div>
      <label className="product-workspace-picker">
        <span className="product-workspace-label">Workspace</span>
        <select aria-label="Active workspace" disabled={busy} value={workspace.id} onChange={event => onSwitch(event.target.value, onNavigate)}>
          {workspaces.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
      </label>
      <nav aria-label="Workspace navigation" className="product-nav workspace-navigation">
        {navLink({ label: 'Dashboard', to: '/app', icon: LayoutDashboard })}
        {navLink({ label: 'File manager', to: '/app/files', icon: FolderOpen, exact: false })}
        <details className="workspace-nav-group" ref={formsGroup} open>
          <summary className="workspace-nav-title"><span>Forms</span><span>{forms.length}</span><ChevronDown size={13} aria-hidden="true" /></summary>
          {navLink({ label: 'All forms', to: '/app/forms', icon: ClipboardList })}
          {workspace.canManageForms && <Link className="product-nav-link workspace-create-link" to="/app/forms?new=true" onClick={onNavigate}><Plus size={17} aria-hidden="true" /> New form</Link>}
          {quickForms.map(form => {
            const to = `/app/forms/${form.id}`;
            const isCurrent = form.id === activeFormId;
            return (
              <details className="workspace-nav-details" key={form.id} ref={isCurrent ? currentForm : undefined} open={isCurrent || undefined}>
                <summary><FileText size={16} aria-hidden="true" /><span>{form.name}</span>{form.starred && <Star size={13} fill="currentColor" aria-hidden="true" />}<ChevronDown size={14} aria-hidden="true" /></summary>
                <div className="workspace-form-links">
                  <Link className="product-nav-link" to={to} onClick={onNavigate}
                    aria-current={isCurrent && setupRoute ? 'page' : undefined}>Setup</Link>
                  {workspace.canManageForms && <NavLink end className="product-nav-link" to={`${to}/settings`} onClick={onNavigate}>Settings</NavLink>}
                  <NavLink end className="product-nav-link" to={`${to}/submissions`} onClick={onNavigate}>Submissions</NavLink>
                  {workspace.canManageForms && <NavLink end className="product-nav-link" to={`${to}/integrations`} onClick={onNavigate}>Integrations</NavLink>}
                </div>
              </details>
            );
          })}
        </details>
        <details className="workspace-nav-group" ref={accountGroup} open>
          <summary className="workspace-nav-title"><span>Account</span><ChevronDown size={13} aria-hidden="true" /></summary>
          {accountLinks.filter(item => owner || !item.ownerOnly).map(navLink)}
        </details>
      </nav>
      <div className="product-sidebar-bottom workspace-navigation-bottom">
        {owner && workspace.plan !== 'pro' && workspace.plan !== 'business' && (
          <Link className="workspace-upgrade-link" to="/app/billing?upgrade=true" onClick={onNavigate}>
            <Sparkles size={18} aria-hidden="true" />
            <span><strong>Explore Pro</strong><small>More submissions and integrations</small></span>
          </Link>
        )}
        <details className="workspace-nav-details workspace-help-links">
          <summary><CircleHelp size={17} aria-hidden="true" /><span>Help &amp; support</span><ChevronDown size={14} aria-hidden="true" /></summary>
          <nav aria-label="Product help" className="workspace-form-links">
            {[
              ['Chat with support', { to: 'messages' }],
              ['What’s new', { to: 'updates' }],
              ['Feedback', { to: 'feedback' }],
              ['Roadmap', { to: 'roadmap' }],
              ['Help center', { to: 'help' }],
            ].map(([label, target]) => <button key={label} type="button" className="product-nav-link workspace-help-button" disabled={support.busy} onClick={() => { onNavigate?.(); void support.open(target); }}>{label}</button>)}
            <ProviderLink className="product-nav-link" to="/docs" onClick={onNavigate}><BookOpen size={16} aria-hidden="true" /> Documentation</ProviderLink>
            <ProviderLink className="product-nav-link" to="/status" onClick={onNavigate}>Service status</ProviderLink>
          </nav>
        </details>
        {typeof limit === 'number' && limit > 0 && (
          <Link className="workspace-sidebar-usage" to="/app/billing" onClick={onNavigate}>
            <span><strong>This month</strong><span>{used.toLocaleString()} / {limit.toLocaleString()}</span></span>
            <progress value={Math.min(used, limit)} max={limit} aria-label="Monthly submissions used" />
          </Link>
        )}
        <div className="product-profile workspace-profile">
          <span aria-hidden="true">{user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : shortName[0]?.toUpperCase() || '?'}</span>
          <Link className="product-account" to="/app/account/profile" onClick={onNavigate} title={shortName}>{shortName}</Link>
          <button type="button" aria-label="Sign out" title="Sign out" className="product-icon-button" disabled={busy} onClick={onSignOut}><LogOut size={17} aria-hidden="true" /></button>
        </div>
      </div>
    </>
  );
}

export default function WorkspaceShell({ session, forms, onSession, children }) {
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const main = useRef(null);
  const drawer = useRef(null);
  const drawerTitle = useId();
  const { busy, error, run } = useProductAction();

  useEffect(() => {
    drawer.current?.close();
    main.current?.focus({ preventScroll: true });
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);

  useEffect(() => {
    const compact = window.matchMedia('(max-width: 920px)');
    function closeOnDesktop(event) {
      if (!event.matches && drawer.current?.open) {
        drawer.current.close();
        main.current?.focus({ preventScroll: true });
      }
    }
    compact.addEventListener('change', closeOnDesktop);
    return () => compact.removeEventListener('change', closeOnDesktop);
  }, []);

  function closeDrawer() { drawer.current?.close(); }

  function switchWorkspace(id, onNavigate) {
    void run(async () => {
      const next = await productApi('/workspace/switch', { method: 'POST', body: { id } });
      onNavigate?.();
      onSession(next);
      navigate('/app');
    });
  }

  function signOut() {
    void run(async () => {
      await productApi('/auth/logout', { method: 'POST' });
      closeWorkspaceUserJot(true);
      closeDrawer();
      navigate('/app/login', { replace: true });
      onSession(null);
    });
  }

  const navigationProps = { session, forms, busy, onSwitch: switchWorkspace, onSignOut: signOut };
  return (
    <div className="product-shell workspace-shell">
      <WorkspaceUserJotProvider>
        <a href="#product-content" className="product-skip">Skip to content</a>
        <div className="workspace-mobile-bar">
          <ProductBrand />
          <button className="product-icon-button workspace-menu-trigger" type="button" aria-label="Open workspace navigation" aria-haspopup="dialog" onClick={() => drawer.current.showModal()}><Menu size={23} aria-hidden="true" /></button>
        </div>
        <aside className="product-sidebar workspace-sidebar" data-userjot-capture-mask><WorkspaceNavigation {...navigationProps} /></aside>
        <dialog
          className="workspace-drawer"
          data-userjot-capture-mask
          ref={drawer}
          aria-labelledby={drawerTitle}
          onClick={event => { if (event.target === drawer.current) closeDrawer(); }}
        >
          <div className="workspace-drawer-inner">
            <div className="workspace-drawer-header">
              <h2 id={drawerTitle}>Workspace navigation</h2>
              <button type="button" className="product-icon-button" aria-label="Close workspace navigation" onClick={closeDrawer} autoFocus><X size={20} aria-hidden="true" /></button>
            </div>
            <ProductNotice error={error} />
            <WorkspaceNavigation {...navigationProps} onNavigate={closeDrawer} />
          </div>
        </dialog>
        <main id="product-content" className="product-content" data-userjot-capture-mask tabIndex={-1} ref={main}>
          <ProductNotice error={error} />
          {children}
          <footer className="workspace-footer">
            <span>© {new Date().getFullYear()} Forms4Web</span>
            <ProviderLink to="/privacy">Privacy</ProviderLink>
            <ProviderLink to="/terms">Terms</ProviderLink>
          </footer>
        </main>
      </WorkspaceUserJotProvider>
    </div>
  );
}
