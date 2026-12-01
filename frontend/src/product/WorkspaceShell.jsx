import { ArrowRight, Building2, ChevronDown, ClipboardList, FileText, FolderOpen, LayoutDashboard, Menu, PanelLeftClose, PanelLeftOpen, Plus, Settings, Sparkles, Star, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { planName } from '../content/plans.js';
import ProviderLink from '../ProviderLink.jsx';
import SelectField from '../SelectField.jsx';
import { productApi, useProductAction } from './api';
import { ProductBrand, ProductNotice } from './components';
import WorkspaceProfileMenu from './WorkspaceProfileMenu';
import { closeWorkspaceUserJot, WorkspaceUserJotProvider } from './WorkspaceUserJot';
import './workspace-shell.css';

function readPreference(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function savePreference(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* The current session still keeps the preference. */ }
}

function WorkspaceNavigation({ session, forms, collapsed = false, onNavigate, onSwitch, onSignOut, busy, theme, onThemeChange }) {
  const { pathname } = useLocation();
  const formsGroup = useRef(null);
  const currentForm = useRef(null);
  const { user, workspace, workspaces } = session;
  const used = workspace.submissionsUsed ?? 0;
  const limit = workspace.submissionLimit;
  const route = pathname.replace(/\/+$/, '');
  const formRoute = route === '/app/forms' || route.startsWith('/app/forms/');
  const [, , , activeFormId, activeFormTab] = formRoute ? route.split('/') : [];
  const setupRoute = activeFormTab !== 'submissions'
    && (!workspace.canManageForms || !['settings', 'integrations'].includes(activeFormTab));
  const quickForms = [...forms.filter(form => form.starred), ...forms.filter(form => !form.starred)];
  const owner = workspace.role === 'owner';

  useEffect(() => {
    if (formRoute && formsGroup.current) formsGroup.current.open = true;
    if (currentForm.current) currentForm.current.open = true;
  }, [route, formRoute, collapsed]);

  function navLink({ label, to, icon: Icon, exact = true }) {
    return <NavLink end={exact} className="product-nav-link" to={to} onClick={onNavigate} title={collapsed ? label : undefined} aria-label={collapsed ? label : undefined}>
      <Icon size={17} aria-hidden="true" />{!collapsed && <span>{label}</span>}
    </NavLink>;
  }

  const allForms = navLink({ label: 'All forms', to: '/app/forms', icon: ClipboardList, exact: !collapsed });
  const newForm = workspace.canManageForms && <Link className="product-nav-link workspace-create-link" to="/app/forms?new=true" onClick={onNavigate}
    title={collapsed ? 'New form' : undefined} aria-label={collapsed ? 'New form' : undefined}>
    <Plus size={17} aria-hidden="true" />{!collapsed && <span>New form</span>}
  </Link>;

  return (
    <>
      <div className="product-workspace-picker">
        {!collapsed && <span className="workspace-picker-heading">
          <span className="product-workspace-label">Workspace</span>
          <span className="workspace-plan-badge">{planName(workspace.plan)}</span>
        </span>}
        <SelectField aria-label="Active workspace" title={collapsed ? workspace.name : undefined}
          icon={collapsed ? <Building2 size={18} aria-hidden="true" /> : undefined}
          disabled={busy} value={workspace.id} onValueChange={id => onSwitch(id, onNavigate)}
          options={workspaces.map(({ id, name }) => ({ value: id, label: name }))} />
      </div>
      <div className="workspace-navigation-scroll">
        <nav aria-label="Workspace navigation" className="product-nav workspace-navigation">
          {navLink({ label: 'Dashboard', to: '/app', icon: LayoutDashboard })}
          {navLink({ label: 'File manager', to: '/app/files', icon: FolderOpen, exact: false })}
          {navLink({ label: 'Workspace settings', to: '/app/workspace', icon: Settings })}
          {collapsed ? <>{allForms}{newForm}</> : <details className="workspace-nav-group" ref={formsGroup} open>
            <summary className="workspace-nav-title"><span>Forms</span><span>{forms.length}</span><ChevronDown size={13} aria-hidden="true" /></summary>
            {allForms}
            {newForm}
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
          </details>}
        </nav>
        {!collapsed && <div className="workspace-navigation-bottom">
          {typeof limit === 'number' && limit > 0 && (
            <Link className="workspace-sidebar-usage" to="/app/billing" onClick={onNavigate}>
              <span><strong>Monthly usage</strong><span>{used.toLocaleString()} / {limit.toLocaleString()}</span></span>
              <progress value={Math.min(used, limit)} max={limit} aria-label="Monthly submissions used" />
            </Link>
          )}
          {owner && workspace.plan !== 'pro' && workspace.plan !== 'business' && (
            <section className="workspace-upgrade-card" aria-label="Forms4Web Pro">
              <div className="workspace-upgrade-title">
                <Sparkles size={16} aria-hidden="true" />
                <strong>Forms4Web Pro</strong>
              </div>
              <p>More submissions, file uploads, and integrations.</p>
              <Link className="workspace-upgrade-link" to="/app/billing?upgrade=true" onClick={onNavigate}>
                Explore Pro <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </section>
          )}
        </div>}
      </div>
      <WorkspaceProfileMenu {...{ user, owner, collapsed, theme, onThemeChange, onNavigate, onSignOut, busy }} />
    </>
  );
}

export default function WorkspaceShell({ session, forms, onSession, children }) {
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const main = useRef(null);
  const drawer = useRef(null);
  const drawerTitle = useId();
  const sidebarId = useId();
  const [collapsed, setCollapsed] = useState(() => readPreference('forms4web-sidebar') === 'collapsed');
  const [theme, setTheme] = useState(() => readPreference('forms4web-theme') === 'dark' ? 'dark' : 'light');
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

  function toggleSidebar() {
    savePreference('forms4web-sidebar', collapsed ? 'expanded' : 'collapsed');
    setCollapsed(!collapsed);
  }

  function changeTheme(next) {
    savePreference('forms4web-theme', next);
    setTheme(next);
  }

  const navigationProps = { session, forms, busy, onSwitch: switchWorkspace, onSignOut: signOut, theme, onThemeChange: changeTheme };
  const toggleLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <div className="product-shell workspace-shell" data-theme={theme} data-sidebar-collapsed={collapsed}>
      <WorkspaceUserJotProvider>
        <a href="#product-content" className="product-skip">Skip to content</a>
        <div className="workspace-mobile-bar">
          <ProductBrand />
          <button className="product-icon-button workspace-menu-trigger" type="button" aria-label="Open workspace navigation" aria-haspopup="dialog" onClick={() => drawer.current.showModal()}><Menu size={23} aria-hidden="true" /></button>
        </div>
        <aside className="product-sidebar workspace-sidebar" id={sidebarId} aria-label="Workspace sidebar" data-userjot-capture-mask>
          <div className="workspace-navigation-top">
            {!collapsed && <ProductBrand />}
            <button className="product-icon-button workspace-sidebar-toggle" type="button" aria-label={toggleLabel}
              title={toggleLabel} aria-expanded={!collapsed} aria-controls={sidebarId} onClick={toggleSidebar}><ToggleIcon size={19} aria-hidden="true" /></button>
          </div>
          <WorkspaceNavigation {...navigationProps} collapsed={collapsed} />
        </aside>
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
          <div className="workspace-page">
            <ProductNotice error={error} />
            {children}
          </div>
          <footer className="workspace-footer">
            <span>© {new Date().getFullYear()} Forms4Web</span>
            <nav aria-label="Footer">
              <ProviderLink to="/privacy">Privacy</ProviderLink>
              <ProviderLink to="/terms">Terms</ProviderLink>
              <ProviderLink to="/docs">Docs</ProviderLink>
              <ProviderLink to="/status">Status</ProviderLink>
              <ProviderLink to="/dpa">DPA</ProviderLink>
            </nav>
          </footer>
        </main>
      </WorkspaceUserJotProvider>
    </div>
  );
}
