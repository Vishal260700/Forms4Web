import { BookOpen, ChevronDown, ChevronUp, CircleHelp, CreditCard, KeyRound, LogOut, Mail, Moon, Sun, UserRound, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import ProviderLink from '../ProviderLink.jsx';
import { profileInitials } from './components';
import { useWorkspaceUserJot } from './WorkspaceUserJot';

const accountLinks = [
  { label: 'My account', to: '/app/account/profile', icon: UserRound },
  { label: 'Linked emails', to: '/app/account/emails', icon: Mail },
  { label: 'Team management', to: '/app/account/team', icon: UsersRound },
  { label: 'API Keys', to: '/app/api-keys', icon: KeyRound, ownerOnly: true },
  { label: 'Billing and usage', to: '/app/billing', icon: CreditCard },
];

const helpActions = [
  ['Chat with support', { to: 'messages' }],
  ['Help center', { to: 'help' }],
  ['What’s new', { to: 'updates' }],
  ['Feedback', { to: 'feedback' }],
  ['Roadmap', { to: 'roadmap' }],
];

export default function WorkspaceProfileMenu({ user, owner, collapsed, theme, onThemeChange, onNavigate, onSignOut, busy }) {
  const { key } = useLocation();
  const support = useWorkspaceUserJot();
  const [open, setOpen] = useState(false);
  const profile = useRef(null);
  const trigger = useRef(null);
  const popup = useRef(null);
  const id = useId();
  const name = user.name?.trim() || user.email;
  const darkMode = theme === 'dark';
  const ThemeIcon = darkMode ? Moon : Sun;

  const closeWithFocus = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);

  useEffect(() => { setOpen(false); }, [key]);

  useEffect(() => {
    if (!open) return;
    popup.current?.querySelector('a')?.focus({ preventScroll: true });
    function dismissOutside(event) {
      if (!profile.current?.contains(event.target)) setOpen(false);
    }
    function dismissOnEscape(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeWithFocus();
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [open, closeWithFocus]);

  function navigate() {
    closeWithFocus();
    onNavigate?.();
  }

  return (
    <div className="workspace-profile" ref={profile}
      onBlur={event => {
        const next = event.relatedTarget;
        // A pointer click on a button in WebKit can give focus to the containing dialog.
        if (next instanceof Node && !event.currentTarget.contains(next) && !next.contains(event.currentTarget)) setOpen(false);
      }}>
      <button type="button" className="workspace-profile-trigger" ref={trigger}
        aria-label={`Account options for ${name}`} aria-expanded={open} aria-controls={id}
        title={collapsed ? `Account options for ${name}` : name}
        onClick={event => { event.currentTarget.focus(); setOpen(!open); }}>
        <span className="workspace-profile-avatar" aria-hidden="true">
          {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : profileInitials(user)}
        </span>
        {!collapsed && <><span className="workspace-profile-name">{name}</span><ChevronUp size={16} aria-hidden="true" /></>}
      </button>
      <div id={id} ref={popup} className="workspace-profile-popup" role="group" aria-label="Account options" hidden={!open}>
        {open && <>
          {accountLinks.filter(link => owner || !link.ownerOnly).map(({ label, to, icon: Icon }) => (
            <NavLink key={to} end className="product-nav-link" to={to} onClick={navigate}>
              <Icon size={16} aria-hidden="true" />{label}
            </NavLink>
          ))}
          <details className="workspace-profile-help">
            <summary className="product-nav-link"><CircleHelp size={16} aria-hidden="true" />Help and support<ChevronDown size={14} aria-hidden="true" /></summary>
            <nav className="workspace-form-links" aria-label="Product help">
              {helpActions.map(([label, target]) => <button key={label} type="button" className="product-nav-link workspace-profile-action"
                disabled={support.busy} onClick={() => { navigate(); void support.open(target); }}>{label}</button>)}
              <ProviderLink className="product-nav-link" to="/docs" onClick={navigate}><BookOpen size={16} aria-hidden="true" />Documentation</ProviderLink>
              <ProviderLink className="product-nav-link" to="/status" onClick={navigate}>Service status</ProviderLink>
            </nav>
          </details>
          <div className="workspace-profile-footer">
            <button type="button" className="product-nav-link workspace-profile-action" disabled={busy}
              onClick={() => { closeWithFocus(); onSignOut(); }}><LogOut size={16} aria-hidden="true" />Sign out</button>
            <button type="button" className="product-icon-button workspace-profile-theme" aria-label="Dark mode" aria-pressed={darkMode}
              title={darkMode ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => onThemeChange(darkMode ? 'light' : 'dark')}>
              <ThemeIcon size={16} aria-hidden="true" />
            </button>
          </div>
        </>}
      </div>
    </div>
  );
}
