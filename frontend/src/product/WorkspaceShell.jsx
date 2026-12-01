import { ArrowRight, ClipboardList, FileText, FolderOpen, LayoutDashboard, Mail, Menu, PanelLeftClose, PanelLeftOpen, Plus, Search, Sparkles, Star, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import { productApi, useProductAction } from './api';
import { ProductBrand } from './components';
import { useToast } from './Toast';
import WorkspaceChangeDialog from './WorkspaceChangeDialog';
import WorkspaceMenu from './WorkspaceMenu';
import WorkspaceProfileMenu from './WorkspaceProfileMenu';
import { closeWorkspaceUserJot, WorkspaceUserJotProvider } from './WorkspaceUserJot';
import './workspace-shell.css';

function readPreference(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function savePreference(key, value) {
  try { window.localStorage.setItem(key, value); } catch { /* The current session still keeps the preference. */ }
}

function SidebarForms({ forms, canManage, collapsed, onNavigate }) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const searchId = useId();
  const searchInput = useRef(null);
  const searchToggle = useRef(null);
  const newForm = canManage && <Link to="/app/forms?new=true" state={{ openedCreateForm: true }} onClick={onNavigate}
    className="product-icon-button workspace-form-control" aria-label="New form" title="New form" aria-haspopup="dialog">
    <Plus size={18} aria-hidden="true" />
  </Link>;

  useEffect(() => {
    if (searchOpen && !collapsed) searchInput.current?.focus();
  }, [searchOpen, collapsed]);

  function closeSearch() {
    setSearchOpen(false);
    setSearch('');
    searchToggle.current?.focus();
  }

  if (collapsed) return <>
    <NavLink className="product-nav-link" to="/app/forms" aria-label="Forms" title="Forms" onClick={onNavigate}>
      <ClipboardList size={17} aria-hidden="true" />
    </NavLink>
    {newForm}
  </>;

  const query = search.trim().toLocaleLowerCase();
  const matches = forms.filter(form => form.name.toLocaleLowerCase().includes(query));
  const listed = [...matches.filter(form => form.starred), ...matches.filter(form => !form.starred)];
  return <div className="workspace-nav-forms">
    <div className="workspace-forms-heading">
      <NavLink end className="workspace-forms-title" to="/app/forms" onClick={onNavigate}>Forms</NavLink>
      <button type="button" ref={searchToggle} className="product-icon-button workspace-form-control" aria-label="Search forms" title="Search forms"
        aria-expanded={searchOpen} aria-controls={searchId} onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}>
        <Search size={16} aria-hidden="true" />
      </button>
      {newForm}
    </div>
    <div id={searchId} hidden={!searchOpen}>
      {searchOpen && <label className="product-search workspace-form-search">
        <input ref={searchInput} type="search" aria-label="Search by form name" placeholder="Search forms" value={search}
          onChange={event => setSearch(event.target.value)} onKeyDown={event => {
            if (event.key === 'Escape') { event.preventDefault(); closeSearch(); }
          }} />
      </label>}
    </div>
    {listed.length > 0 && <ul className="workspace-form-list" aria-label="Forms">
      {listed.map(form => <li key={form.id}>
        <NavLink className="product-nav-link" to={`/app/forms/${encodeURIComponent(form.id)}`} title={form.name} onClick={onNavigate}>
          <FileText size={16} aria-hidden="true" /><span>{form.name}</span>
          {form.starred && <Star size={13} fill="currentColor" aria-hidden="true" />}
        </NavLink>
      </li>)}
    </ul>}
    {query && !listed.length && <p className="workspace-forms-empty" role="status">No matching forms</p>}
  </div>;
}

function WorkspaceNavigation({ session, forms, collapsed = false, onNavigate, onSwitch, onWorkspaceChange, onSignOut, busy, theme, onThemeChange }) {
  const { user, workspace, workspaces } = session;
  const used = workspace.submissionsUsed ?? 0;
  const limit = workspace.submissionLimit;
  const owner = workspace.role === 'owner';
  const showProUpgrade = owner && (workspace.plan === 'free' || workspace.plan === 'starter');

  function navLink({ label, to, icon: Icon, exact = true }) {
    return <NavLink end={exact} className="product-nav-link" to={to} onClick={onNavigate} title={collapsed ? label : undefined} aria-label={collapsed ? label : undefined}>
      <Icon size={17} aria-hidden="true" />{!collapsed && <span>{label}</span>}
    </NavLink>;
  }

  return (
    <>
      <WorkspaceMenu {...{ workspace, workspaces, collapsed, busy, onSwitch }}
        onAdd={() => onWorkspaceChange('add')} onDelete={() => onWorkspaceChange('delete')} />
      <div className="workspace-navigation-scroll">
        <nav aria-label="Workspace navigation" className="product-nav workspace-navigation">
          {navLink({ label: 'Dashboard', to: '/app', icon: LayoutDashboard })}
          {navLink({ label: 'File manager', to: '/app/files', icon: FolderOpen, exact: false })}
          {navLink({ label: 'Invitations', to: '/app/invitations', icon: Mail })}
          <SidebarForms key={workspace.id} forms={forms} canManage={workspace.canManageForms} collapsed={collapsed} onNavigate={onNavigate} />
        </nav>
        {!collapsed && <div className="workspace-navigation-bottom">
          {typeof limit === 'number' && limit > 0 && (
            <Link className="workspace-sidebar-usage" to="/app/billing" onClick={onNavigate}>
              <span><strong>Monthly usage</strong><span>{used.toLocaleString()} / {limit.toLocaleString()}</span></span>
              <progress value={Math.min(used, limit)} max={limit} aria-label="Monthly submissions used" />
            </Link>
          )}
          {showProUpgrade && (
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
  const [workspaceChange, setWorkspaceChange] = useState(null);
  const toast = useToast();
  const { busy, run } = useProductAction(toast.error);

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

  function updateWorkspace(next) {
    closeDrawer();
    onSession(next);
    navigate('/app');
  }

  function switchWorkspace(id) {
    void run(async () => {
      const next = await productApi('/workspace/switch', { method: 'POST', body: { id } });
      updateWorkspace(next);
      toast.success(`Switched to ${next.workspace.name}.`);
    });
  }

  function signOut() {
    void run(async () => {
      await productApi('/auth/logout', { method: 'POST' });
      closeWorkspaceUserJot(true);
      closeDrawer();
      navigate('/app/login', { replace: true });
      onSession(null);
      toast.success('Signed out.');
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

  const navigationProps = { session, forms, busy, onSwitch: switchWorkspace, onWorkspaceChange: setWorkspaceChange, onSignOut: signOut, theme, onThemeChange: changeTheme };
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
              <button type="button" className="product-dialog-close" aria-label="Close workspace navigation" onClick={closeDrawer} autoFocus><X size={19} aria-hidden="true" /></button>
            </div>
            <WorkspaceNavigation {...navigationProps} onNavigate={closeDrawer} />
          </div>
        </dialog>
        {workspaceChange && <WorkspaceChangeDialog deleting={workspaceChange === 'delete'} workspace={session.workspace}
          workspaceCount={session.workspaces.length} onClose={() => setWorkspaceChange(null)} onChanged={updateWorkspace} />}
        <main id="product-content" className="product-content" data-userjot-capture-mask tabIndex={-1} ref={main}>
          <div className="workspace-page">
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
