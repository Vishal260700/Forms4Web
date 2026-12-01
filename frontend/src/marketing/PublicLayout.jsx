import { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Outlet, useLocation } from 'react-router-dom';
import { xProfile } from '../content/public-brand.js';
import ProviderLink from '../ProviderLink.jsx';

export const navigation = [
  ['Features', '/features'], ['Templates', '/templates'], ['Pricing', '/pricing'],
  ['Blog', '/blog'], ['Docs', '/docs'],
];

const footerGroups = [
  ['Product', [['Features', '/features'], ['Pricing', '/pricing'], ['Platforms', '/platforms'], ['Integrations', '/integrations'], ['Documentation', '/docs']]],
  ['Resources', [['Templates', '/templates'], ['Form examples', '/examples'], ['File upload example', '/examples/file-upload-form'], ['CAPTCHA example', '/examples/recaptcha-contact-form'], ['Blog', '/blog'], ['Compare alternatives', '/alternatives'], ['Developer tools', '/tools']]],
  ['Company', [['Help & support', '/help'], ['Contact us', '/contact'], ['Submit feedback', '/feedback'], ['Service status', '/status'], ['Updates & social', '/updates']]],
  ['Policies', [['Terms of service', '/terms'], ['Privacy policy', '/privacy'], ['Acceptable use', '/acceptable-use'], ['Data processing', '/dpa'], ['Report abuse', '/report-abuse']]],
];

export function Brand() {
  return <ProviderLink className="wordmark" to="/" aria-label="Forms4Web home"><img src="/favicon.svg" width="36" height="36" alt="" /><span>Forms<span className="wordmark-number">4</span>Web</span></ProviderLink>;
}

function SiteHeader() {
  const [expanded, setExpanded] = useState(false);
  const menuToggle = useRef(null);
  const location = useLocation();
  useEffect(() => { setExpanded(false); }, [location.key]);

  function dismiss(event) {
    if (event.key !== 'Escape' || !expanded) return;
    setExpanded(false);
    menuToggle.current?.focus();
  }

  return <header className="site-header" onKeyDown={dismiss}>
    <div className="site-nav wrap">
      <Brand />
      <button type="button" className="menu-toggle" ref={menuToggle} aria-label={expanded ? 'Close menu' : 'Open menu'} aria-expanded={expanded} aria-controls="site-menu" onClick={() => setExpanded(!expanded)}>
        {expanded ? <X size={23} /> : <Menu size={23} />}
      </button>
      <div className="site-menu" id="site-menu" data-expanded={expanded}>
        <nav aria-label="Main navigation">
          {navigation.map(([title, href]) => <ProviderLink nav key={href} to={href}>{title}</ProviderLink>)}
        </nav>
        <div className="nav-actions">
          <ProviderLink className="nav-signin" to="/app">Log in</ProviderLink>
          <ProviderLink className="button button-yellow button-small" to="/app/new">Create a form</ProviderLink>
        </div>
      </div>
    </div>
  </header>;
}

function SiteFooter() {
  return <footer className="site-footer">
    <div className="wrap footer-grid">
      <div className="footer-brand"><Brand /><p>A form backend for the sites you build.</p></div>
      {footerGroups.map(([title, items]) => <div key={title} className="footer-group">
        <h2>{title}</h2>
        {items.map(([label, url]) => <ProviderLink to={url} key={url}>{label}</ProviderLink>)}
        {title === 'Company' && xProfile && <a href={xProfile.url}>Follow on X</a>}
      </div>)}
    </div>
    <div className="wrap footer-end"><span>© {new Date().getFullYear()} Forms4Web</span><ProviderLink to="/status">Service status</ProviderLink></div>
  </footer>;
}

export function usePageTitle(title, description) {
  useEffect(() => {
    document.title = title ? `${title} · Forms4Web` : 'Forms4Web — Website forms, straight to your inbox';
    if (!description) return;
    const meta = document.querySelector('meta[name="description"]');
    const old = meta?.content;
    if (meta) meta.content = description;
    return () => { if (meta) meta.content = old; };
  }, [title, description]);
}

export default function PublicLayout() {
  const { pathname, hash } = useLocation();
  const main = useRef(null);
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current !== pathname) {
      previousPath.current = pathname;
      main.current?.focus({ preventScroll: true });
    }
    if (!hash) {
      window.scrollTo(0, 0);
      return;
    }
    const frame = requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView());
    return () => cancelAnimationFrame(frame);
  }, [pathname, hash]);
  return <>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <SiteHeader />
    <main id="main-content" tabIndex={-1} ref={main}><Outlet /></main>
    <SiteFooter />
  </>;
}
