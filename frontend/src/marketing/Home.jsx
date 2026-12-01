import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, CodeXml, Globe2, Inbox, KeyRound, Mail, Play, ShieldCheck, Workflow } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { approvedTestimonials } from '../content/public-brand.js';
import ProviderLink from '../ProviderLink.jsx';
import HomeDemo from './HomeDemo.jsx';
import { CodeTabs } from './Snippets.jsx';
import { usePageTitle } from './PublicLayout.jsx';

const platformItems = [
  ['HTML', 'html', 'html-contact-form'], ['JavaScript', 'javascript', 'javascript-contact-form'],
  ['React', 'react', 'react-contact-form'], ['Next.js', 'nextjs', 'nextjs-contact-form'],
  ['Tailwind CSS', 'tailwind', 'tailwindcss-contact-form'], ['Webflow', 'webflow', 'webflow-contact-form'],
  ['Astro', 'astro', 'astro-contact-form'], ['Vue', 'vue', 'vue-contact-form'],
];

const hostItems = [
  ['Vercel', 'vercel', '/platforms/vercel-contact-form'], ['Netlify', 'netlify', '/platforms/netlify-contact-form'],
  ['Cloudflare Pages', 'cloudflare', '/platforms/cloudflare-contact-form'], ['GitHub Pages', 'github', '/docs/hosting'],
];

export const highlights = [
  { icon: CodeXml, title: 'Use your own form', body: 'Keep your markup, fields, and styles. Add a submission URL and a form key.' },
  { icon: Mail, title: 'Get submissions by email', body: 'Send notifications to verified email addresses and check each message’s delivery status.' },
  { icon: Inbox, title: 'Review and export submissions', body: 'Open the inbox for any form to read responses or download them as a CSV.' },
  { icon: ShieldCheck, title: 'Filter spam and restrict origins', body: 'Add a honeypot, enable CAPTCHA, or allow submissions from specific websites.' },
  { icon: Globe2, title: 'Keep your current host', body: 'Use Forms4Web with static sites, JavaScript frameworks, and website builders.' },
  { icon: Workflow, title: 'Organize forms by workspace', body: 'Give each form its own key, inbox, and settings while keeping related forms together.' },
];

export const homeFaq = [
  ['Can I use Forms4Web on a static website?', 'Yes. Add your form key and the Forms4Web submission URL to a regular HTML form. Vercel, Netlify, GitHub Pages, and other static hosts can all serve the page.'],
  ['Do I need to keep my form key secret?', 'Your form key belongs in public form markup. Restrict allowed origins to your domains, and rotate the key from your dashboard if you need to replace it.'],
  ['How many submissions do I get on Free?', 'Each Free workspace can accept up to 250 submissions per calendar month. Usage resets at the beginning of the next month.'],
  ['Can I see submissions without opening email?', 'Yes. Open a form in your workspace to see its submissions and email delivery state. You can also download the inbox as a CSV file.'],
  ['Where do I go if my form does not work?', 'Check the form setup guide for field names, form keys, origin restrictions, and response handling. If you still need help, send the public URL of your form to support.'],
];

export function Faq({ entries = homeFaq }) {
  return <div className="faq-list">{entries.map(([question, answer]) => <details key={question}>
    <summary>{question}<ChevronDown size={19} aria-hidden="true" /></summary>
    <p>{answer}</p>
  </details>)}</div>;
}

function PlatformTile({ item, href }) {
  const [name, asset] = item;
  return <ProviderLink to={href} className="platform-tile"><img src={`/platforms/${asset}.svg`} height="25" width="25" alt="" />{name}</ProviderLink>;
}

function CustomerTestimonials() {
  if (!approvedTestimonials.length) return null;
  return <section className="wrap section" aria-labelledby="testimonial-title">
    <div className="section-intro"><h2 id="testimonial-title">What customers say</h2></div>
    <div className="testimonial-grid">{approvedTestimonials.map(({ quote, name, role, sourceUrl }) => <figure className="testimonial-card" key={quote}>
      <blockquote>{quote}</blockquote>
      <figcaption>{sourceUrl ? <a className="text-link" href={sourceUrl}>{name}</a> : <strong>{name}</strong>}{role && <span>{role}</span>}</figcaption>
    </figure>)}</div>
  </section>;
}

export default function Home() {
  usePageTitle();
  const { hash } = useLocation();
  const [example, setExample] = useState('code');
  const [startedDemo, setStartedDemo] = useState(false);
  const runExample = useRef(null);

  useEffect(() => {
    if (hash === '#try-it') {
      setExample('demo');
      setStartedDemo(true);
    }
  }, [hash]);

  function openDemo() {
    setExample('demo');
    setStartedDemo(true);
  }

  return <>
    <section className="hero-band" aria-labelledby="home-title">
      <div className="wrap hero">
        <div className="hero-copy">
          <h1 id="home-title">Website forms, <span>straight to your inbox.</span></h1>
          <p className="hero-lead">Add Forms4Web to a form on your site. Get submissions by email and manage them in your dashboard, without running your own form server.</p>
          <div className="actions">
            <ProviderLink className="button button-yellow" to="/app/new">Create a free form <ArrowRight size={17} aria-hidden="true" /></ProviderLink>
            <Link className="hero-demo-link" to="#try-it" onClick={() => { openDemo(); runExample.current?.focus({ preventScroll: true }); }}><Play size={16} aria-hidden="true" /> Try the live demo</Link>
          </div>
          <p className="hero-note"><Check size={17} aria-hidden="true" /> 250 free submissions each month. No credit card required.</p>
        </div>
        <section className="example-panel" id="try-it" aria-label="Interactive contact form example">
          <div className="example-toolbar" role="group" aria-label="Example view">
            <button type="button" aria-pressed={example === 'code'} onClick={() => setExample('code')}><CodeXml size={17} aria-hidden="true" /> View code</button>
            <button ref={runExample} type="button" aria-pressed={example === 'demo'} onClick={openDemo}><Play size={15} aria-hidden="true" /> Run example</button>
          </div>
          <div hidden={example !== 'code'}>
            <CodeTabs />
          </div>
          {startedDemo && <div hidden={example !== 'demo'}><HomeDemo /></div>}
        </section>
      </div>
    </section>

    <section className="platform-band" aria-labelledby="platform-title">
      <div className="wrap platform-wrap">
        <h2 id="platform-title">Works with your stack</h2>
        <div className="platform-tiles">{platformItems.map(item => <PlatformTile key={item[1]} item={item} href={`/platforms/${item[2]}`} />)}</div>
        <Link to="/platforms">Platform guides <ArrowRight size={15} aria-hidden="true" /></Link>
      </div>
    </section>

    <section className="wrap section workflow" id="setup" aria-labelledby="setup-title">
      <div className="section-intro"><h2 id="setup-title">From form to inbox in three steps</h2></div>
      <ol className="workflow-steps">
        <li><span className="step-icon step-yellow"><KeyRound aria-hidden="true" /></span><h3>Get a form key</h3><p>Verify your email, create a form, and copy its public key from the dashboard.</p></li>
        <li><span className="step-icon step-pink"><CodeXml aria-hidden="true" /></span><h3>Connect your form</h3><p>Set the HTML form action and add your key. Keep your existing fields and styles.</p></li>
        <li><span className="step-icon step-mint"><Inbox aria-hidden="true" /></span><h3>Send a test submission</h3><p>Check the form’s inbox and confirm that the email notification arrives.</p></li>
      </ol>
      <div className="section-links"><ProviderLink className="text-link" to="/docs">Read the setup guide</ProviderLink><Link className="text-link" to="/templates">Start from a template</Link><Link className="text-link" to="/examples">Browse form examples</Link></div>
    </section>

    <section className="feature-band"><div className="wrap section">
      <div className="section-intro"><h2>What’s included</h2></div>
      <div className="feature-grid">{highlights.map(({ icon: Icon, title, body }, index) => <article className="feature-card" key={title}><span className={`step-icon ${['step-yellow', 'step-pink', 'step-mint'][index % 3]}`}><Icon aria-hidden="true" /></span><h3>{title}</h3><p>{body}</p></article>)}</div>
      <div className="section-links"><Link className="text-link" to="/features">Explore all features</Link></div>
    </div></section>

    <section className="hosting-band"><div className="wrap section hosting-section">
      <div><h2>Set up forms on your hosting platform</h2><p>Follow a guide for the host where your site already runs.</p></div>
      <div className="platform-tiles">{hostItems.map(item => <PlatformTile key={item[1]} item={item} href={item[2]} />)}</div>
    </div></section>

    <CustomerTestimonials />

    <section className="wrap section faq-section"><div className="section-intro"><h2>Frequently asked questions</h2></div><Faq /></section>

    <section className="wrap bottom-cta"><div><h2>Put your first form online</h2><p>Use the free plan for a portfolio, a landing page, or your next project.</p></div><div className="actions"><ProviderLink to="/app/new" className="button button-yellow">Create a form</ProviderLink><Link to="/pricing" className="button button-white">Compare plans</Link></div></section>
  </>;
}
