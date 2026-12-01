import { useMemo, useState } from 'react';
import { BookOpen, Braces, CodeXml, GitCompare, LayoutTemplate, Plug, Search, Wrench } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import uploadClient from '../../public/client/upload.js?raw';
import { alternatives, articles, examples, integrations, platforms, templates, tools } from '../content/catalog.js';
import { plans } from '../content/plans.js';
import { apiOrigin } from '../public-origin.js';
import ProviderLink from '../ProviderLink.jsx';
import { usePageTitle } from './PublicLayout.jsx';
import { CodeBlock, CopyButton } from './Snippets.jsx';

export const collections = {
  blog: { title: 'Blog', detail: 'Guides for building, hosting, and connecting website forms.', entries: articles, icon: BookOpen, tone: 'step-pink' },
  platforms: { title: 'Platforms', detail: 'Connect Forms4Web to the languages, frameworks, and site builders you use.', entries: platforms, icon: Braces, tone: 'step-yellow' },
  integrations: { title: 'Integrations', detail: 'Send submissions where your team works. Explore webhooks and implementation guides for common destinations.', entries: integrations, icon: Plug, tone: 'step-mint' },
  templates: { title: 'Form templates', detail: 'Start with working markup, make it yours, and connect it with your form key.', entries: templates, icon: LayoutTemplate, tone: 'step-pink' },
  examples: { title: 'Form examples', detail: 'Try common form patterns in your browser and copy the code to your project.', entries: examples, icon: CodeXml, tone: 'step-mint' },
  alternatives: { title: 'Compare alternatives', detail: 'Compare form backends, hosted form builders, and features already available from your host.', entries: alternatives, icon: GitCompare, tone: 'step-pink' },
  tools: { title: 'Developer tools', detail: 'Build email links and encode addresses with two utilities that run in your browser.', entries: tools, icon: Wrench, tone: 'step-yellow' },
};

export function PageIntro({ title, summary, label, children }) {
  return <section className="page-intro"><div className="wrap">
    {label && <p className="page-label">{label}</p>}
    <h1>{title}</h1>
    {summary && <p className="page-summary">{summary}</p>}
    {children && <div className="page-intro-actions">{children}</div>}
  </div></section>;
}

export function NotFound() {
  usePageTitle('Page not found');
  return <PageIntro title="Page not found" summary="We couldn’t find that page."><Link to="/" className="button button-yellow">Go home</Link><Link to="/docs" className="button button-white">Open documentation</Link></PageIntro>;
}

export function CatalogIndex({ collection }) {
  const { title, detail, entries, icon: Icon, tone } = collections[collection];
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  usePageTitle(title, detail);
  const categories = [...new Set(entries.map(entry => entry.category).filter(Boolean))];
  const items = entries.filter(entry => (category === 'All' || entry.category === category)
    && [entry.title, entry.category, entry.summary].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  return <>
    <PageIntro title={title} summary={detail} />
    <div className="wrap page-body">
      {entries.length > 6 && <div className="catalog-controls">
        <label className="catalog-filter"><Search size={19} aria-hidden="true" /><input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label={`Search ${title.toLowerCase()}`} placeholder="Search…" /></label>
        {categories.length > 1 && <div className="tab-choices" aria-label="Filter by category">{['All', ...categories].map(filter => <button type="button" key={filter} aria-pressed={category === filter} onClick={() => setCategory(filter)}>{filter}</button>)}</div>}
      </div>}
      <div className="catalog-grid">{items.map((entry, index) => <Link key={entry.slug} className="catalog-card" to={`/${collection}/${entry.slug}`}>
        <span className={`step-icon ${collection === 'blog' ? ['step-pink', 'step-mint', 'step-yellow'][index % 3] : tone}`}><Icon aria-hidden="true" /></span>
        <h2>{entry.title}</h2>
        <p>{entry.summary}</p>
        {entry.category && <span className="catalog-category">{entry.category}</span>}
      </Link>)}</div>
      {items.length === 0 && <p className="list-empty" role="status">No matches. Try a different search or filter.</p>}
    </div>
  </>;
}

const uploadClientUrl = 'https://forms.yourdomain.com/client/upload.js';
const uploadClientTag = `<script src="${uploadClientUrl}" defer></script>`;

function codeForSite(code) {
  const origin = apiOrigin();
  return code.replaceAll('https://forms.yourdomain.com/api/submit', `${origin}/api/submit`)
    .replaceAll(uploadClientUrl, `${origin}/client/upload.js`);
}

function LiveTemplate({ code, title, notice = 'Submissions stay in this preview' }) {
  // Only repository-authored snippets enter the sandbox. The CSP also prevents real submissions and network requests.
  const markup = code.includes(uploadClientTag)
    ? code.replace(uploadClientTag, '') + `<script>${uploadClient.replace(/<\/script/gi, '<\\/script')}</script>`
    : code;
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><style>
      *{box-sizing:border-box}body{margin:0;padding:24px;color:#281d37;background:#fffdfb;font:16px/1.5 system-ui,sans-serif}form{display:grid;gap:12px;max-width:475px}label{display:block;margin-bottom:6px}input:not([type=checkbox]):not([type=radio]),textarea,select{display:block;max-width:100%;width:100%;margin-top:4px;padding:7px;border:1px solid #9f88aa;border-radius:6px;font:inherit}input[type=file]{font-size:.9rem}textarea{resize:vertical}button{width:max-content;max-width:100%;padding:7px 12px;border:1px solid #281d37;border-radius:7px;background:#ffdc83;color:#281d37;font:inherit;cursor:pointer}fieldset{border:1px solid #decfe7;border-radius:8px;min-width:0}summary{cursor:pointer}dialog{max-width:calc(100% - 24px);border:1px solid #281d37;border-radius:10px}#forms4web-preview-status{color:#24613e;font-weight:700}
      </style></head><body><script>document.addEventListener('submit', function (event) {event.preventDefault();event.stopImmediatePropagation();document.getElementById('forms4web-preview-status').textContent='Test received in this preview.';}, true);</script>${markup}<p id="forms4web-preview-status" role="status"></p></body></html>`;
  return <div className="template-preview"><div className="template-preview-head"><strong>Form preview</strong><span>{notice}</span></div><iframe title={`${title} preview`} sandbox="allow-forms allow-scripts" srcDoc={page} /></div>;
}

function addressPart(value) {
  return value.split(',').map(address => encodeURIComponent(address.trim()).replaceAll('%40', '@')).join(',');
}

const escapeHtml = value => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function MailTool({ type }) {
  const mailto = type === 'mailto-link-generator';
  const [result, setResult] = useState('');
  const [linkMarkup, setLinkMarkup] = useState('');
  function generate(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const email = data.get('email').trim();
    if (!mailto) {
      const encode = value => Array.from(value, character => `&#${character.codePointAt(0)};`).join('');
      setResult(`<a href="${encode(`mailto:${email}`)}">${encode(email)}</a>`);
      return;
    }
    const fields = ['cc', 'bcc', 'subject', 'body'].flatMap(field => data.get(field).trim() ? [`${field}=${encodeURIComponent(data.get(field).trim())}`] : []);
    const url = `mailto:${addressPart(email)}${fields.length ? `?${fields.join('&')}` : ''}`;
    setResult(url);
    setLinkMarkup(`<a href="${escapeHtml(url)}">${escapeHtml(data.get('label').trim() || 'Email us')}</a>`);
  }
  return <div className="tool-panel">
    <form className="site-form" onSubmit={generate}>
      <label>{mailto ? 'To' : 'Email address'}<input name="email" type="email" required multiple={mailto} maxLength={254} placeholder="hello@example.com" /></label>
      {mailto && <><div className="field-grid"><label>CC<input name="cc" type="email" multiple maxLength={254} /></label><label>BCC<input name="bcc" type="email" multiple maxLength={254} /></label></div><label>Subject<input name="subject" maxLength={200} /></label><label>Message<textarea name="body" rows="4" maxLength={2000} /></label><label>Link text (optional)<input name="label" maxLength={100} placeholder="Email us" /></label></>}
      <button type="submit" className="button button-yellow button-small">{mailto ? 'Generate link' : 'Encode email'}</button>
    </form>
    {result && <div className="tool-result" aria-live="polite"><label>Result<textarea rows="4" readOnly value={result} /></label><CopyButton value={result} label={mailto ? 'Copy link' : 'Copy result'} />{mailto && <><CopyButton value={linkMarkup} label="Copy HTML" /><a className="text-link" href={result}>Open email draft</a></>}</div>}
  </div>;
}

function ComparisonTable({ details }) {
  const { provider, comparison: [method, setup], freeQuota } = details;
  return <section className="article-section provider-comparison">
    <h2>Form setup compared</h2>
    <div className="table-scroll" tabIndex={0} role="region" aria-label={`Forms4Web compared with ${provider}`}>
      <table className="comparison-table"><thead><tr><th scope="col">Question</th><th scope="col">Forms4Web</th><th scope="col">{provider}</th></tr></thead><tbody>
        <tr><th scope="row">What do you use?</th><td>Submission endpoint</td><td>{method}</td></tr>
        <tr><th scope="row">How does the form connect?</th><td>Add the Forms4Web URL and a public key to your own form.</td><td>{setup}</td></tr>
        {freeQuota && <tr><th scope="row">Monthly submissions on Free</th><td>{plans[0].submissions.toLocaleString('en-US')}</td><td><a href={freeQuota.url}>{freeQuota.amount.toLocaleString('en-US')} in {provider}’s published limits</a></td></tr>}
        <tr><th scope="row">Where are plans listed?</th><td><Link to="/pricing">Forms4Web pricing</Link></td><td>See the provider’s site below.</td></tr>
      </tbody></table>
    </div>
  </section>;
}

function ItemBody({ entry, collection }) {
  const sourceLinks = entry.sources || [];
  const template = templates.find(item => item.slug === entry.slug || `/templates/${item.slug}` === entry.details?.template);
  const preview = entry.details?.preview;
  const previewCode = preview?.code || template?.sections.find(section => section.code?.includes('<form') && section.language === 'html')?.code;
  const updatedCode = useMemo(() => entry.sections.map(section => section.code && codeForSite(section.code)), [entry]);
  return <>
    {collection === 'tools' && <MailTool key={entry.slug} type={entry.slug} />}
    {(collection === 'templates' || collection === 'examples') && previewCode && <LiveTemplate key={entry.slug} title={entry.title} code={previewCode} notice={preview?.notice} />}
    {collection === 'alternatives' && entry.details?.comparison && <ComparisonTable details={entry.details} />}
    {entry.sections.map(({ title, text, language }, index) => <section key={title} className="article-section"><h2>{title}</h2><p>{text}</p>{updatedCode[index] && <CodeBlock code={updatedCode[index]} label={language ? language.toUpperCase() : 'Code example'} />}</section>)}
    {(entry.details?.article || entry.details?.template || entry.details?.example || sourceLinks.length > 0) && <section className="article-section"><h2>Related resources</h2><ul>
      {entry.details?.article && <li><Link to={entry.details.article}>Read the setup article</Link></li>}
      {entry.details?.template && <li><Link to={entry.details.template}>Open the matching template</Link></li>}
      {entry.details?.example && <li><Link to={entry.details.example}>Open the example</Link></li>}
      {sourceLinks.map(source => <li key={source}><a href={source} target="_blank" rel="noreferrer">{new URL(source).hostname}{collection === 'alternatives' ? ' official site' : ' documentation'}</a></li>)}
    </ul></section>}
  </>;
}

export function CatalogDetail({ collection }) {
  const { slug } = useParams();
  const definition = collections[collection];
  const entry = definition.entries.find(item => item.slug === slug);
  usePageTitle(entry?.title, entry?.summary);
  if (!entry) return <NotFound />;
  const useTemplate = collection === 'templates' || collection === 'examples' && entry.details?.template;
  const appPath = useTemplate ? `/app/new?template=${entry.slug}` : '/app/new';
  return <>
    <PageIntro title={entry.title} summary={entry.summary} label={entry.category} />
    <article className="wrap page-body article-body prose">
      <nav className="breadcrumb" aria-label="Breadcrumb"><Link to={`/${collection}`}>{definition.title}</Link><span aria-hidden="true">/</span><span aria-current="page">{entry.title}</span></nav>
      <ItemBody entry={entry} collection={collection} />
      <div className="article-actions">{collection !== 'tools' && <ProviderLink className="button button-yellow button-small" to={appPath}>{useTemplate ? 'Connect this template' : 'Create a form'}</ProviderLink>}<Link className="text-link" to={`/${collection}`}>Browse {definition.title.toLowerCase()}</Link></div>
    </article>
  </>;
}
