import { useState } from 'react';
import { BookOpen, Braces, ChevronDown, Search, SquareTerminal } from 'lucide-react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { docsEntries, docsGroups, sectionId } from '../content/docs.js';
import { apiOrigin } from '../public-origin.js';
import ProviderLink from '../ProviderLink.jsx';
import { NotFound, PageIntro } from './Catalog.jsx';
import { usePageTitle } from './PublicLayout.jsx';
import { CodeBlock } from './Snippets.jsx';
import './docs.css';

const searchIndex = new Map(docsEntries.map(entry => [
  entry.slug,
  [
    entry.title, entry.summary, entry.slug,
    ...entry.sections.flatMap(section => [
      section.title,
      ...section.paragraphs,
      ...(section.table?.rows.flat() ?? []),
    ]),
  ].join(' ').toLowerCase(),
]));

const overviewCards = [
  {
    title: 'Connect your first form',
    text: 'Create a key, add the form markup, and see your first message in the inbox.',
    path: '/docs/installation',
    icon: BookOpen,
    tone: 'step-yellow',
  },
  {
    title: 'Send a request',
    text: 'See endpoint URLs, request formats, and the JSON response your site gets back.',
    path: '/docs/api-reference',
    icon: SquareTerminal,
    tone: 'step-mint',
  },
  {
    title: 'Choose an installation guide',
    text: 'Use native HTML, a frontend framework, or an embed on your website builder.',
    path: '/docs/js-frameworks',
    icon: Braces,
    tone: 'step-pink',
  },
];

function Navigation({ query, onQueryChange, groups, results, expanded, onExpandedChange }) {
  return <aside className="docs-sidebar" aria-label="Documentation navigation">
    <button type="button" className="docs-toggle" aria-expanded={expanded} aria-controls="docs-browse" onClick={() => onExpandedChange(!expanded)}>
      <span>Browse and search docs</span><ChevronDown size={19} aria-hidden="true" />
    </button>
    <div className="docs-browse" id="docs-browse" data-expanded={expanded}>
      <form className="docs-search" role="search" onSubmit={event => event.preventDefault()}>
        <label htmlFor="docs-search-field"><Search size={17} aria-hidden="true" /><span className="docs-sr-only">Search documentation</span></label>
        <input type="search" id="docs-search-field" value={query} onChange={event => onQueryChange(event.target.value)} placeholder="Search documentation" />
      </form>
      <nav aria-label="Documentation topics">
        <NavLink end to="/docs" className="docs-nav-link">Overview</NavLink>
        {groups.map(({ title, entries }) => <section className="docs-nav-group" key={title}>
          <h2>{title}</h2>
          <ul>{entries.map(entry => <li key={entry.slug}><NavLink onClick={() => onExpandedChange(false)} to={`/docs/${entry.slug}`} className="docs-nav-link">{entry.title}</NavLink></li>)}</ul>
        </section>)}
        {query.trim() && <p className="docs-search-results" role="status">{results ? `${results} ${results === 1 ? 'topic' : 'topics'} found` : 'No matching topics.'}</p>}
      </nav>
    </div>
  </aside>;
}

function Overview({ groups, query }) {
  return <div className="docs-overview">
    {!query.trim() && <div className="docs-overview-cards">{overviewCards.map(({ title, text, path, icon: Icon, tone }) => <Link className="docs-overview-card" key={title} to={path}>
      <span className={`step-icon ${tone}`}><Icon aria-hidden="true" /></span>
      <h2>{title}</h2><p>{text}</p>
    </Link>)}</div>}
    {groups.map(({ title, entries }) => <section className="docs-index-group" key={title}>
      <h2>{title}</h2>
      <ul>{entries.map(entry => <li key={entry.slug}><Link to={`/docs/${entry.slug}`}><strong>{entry.title}</strong><span>{entry.summary}</span></Link></li>)}</ul>
    </section>)}
    {!groups.length && <p className="docs-empty">Try searching for a feature, platform, or response code.</p>}
  </div>;
}

function ArticleLinks({ items }) {
  return <ul className="docs-related">{items.map(([label, href]) => <li key={href}>
    {href.startsWith('/') ? <ProviderLink to={href}>{label}</ProviderLink> : <a href={href}>{label}</a>}
  </li>)}</ul>;
}

function ReferenceTable({ headers, rows }) {
  return <div className="docs-table-scroll" tabIndex={0} role="region" aria-label="Reference table">
    <table className="docs-reference-table">
      <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
      <tbody>{rows.map(([first, ...rest]) => <tr key={first}><th scope="row"><code>{first}</code></th>{rest.map((value, index) => <td key={index}>{value}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

function DocArticle({ entry }) {
  const index = docsEntries.indexOf(entry);
  const next = docsEntries[index + 1];
  const previous = docsEntries[index - 1];

  return <article className="docs-article">
    <div className="docs-article-content">
      <nav className="docs-contents" aria-label="On this page">
        <h2>On this page</h2>
        <ul>{entry.sections.map(({ title }) => <li key={title}><a href={`#${sectionId(title)}`}>{title}</a></li>)}</ul>
      </nav>
      {entry.sections.map(section => <section className="docs-article-section" id={sectionId(section.title)} key={section.title}>
        <h2>{section.title}</h2>
        {section.paragraphs.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        {section.code && <CodeBlock code={section.code.replaceAll('__FORMS4WEB_ORIGIN__', apiOrigin())} label={section.language} />}
        {section.table && <ReferenceTable {...section.table} />}
        {section.links && <ArticleLinks items={section.links} />}
      </section>)}
      <nav className="docs-pagination" aria-label="Adjacent documentation topics">
        {previous && <Link to={`/docs/${previous.slug}`}><span>Previous</span><strong>{previous.title}</strong></Link>}
        {next && <Link to={`/docs/${next.slug}`}><span>Next</span><strong>{next.title}</strong></Link>}
      </nav>
    </div>
  </article>;
}

const intro = 'Set up a form, find the API details, and connect the website tools you already use.';

export default function Docs() {
  const { slug } = useParams();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const entry = docsEntries.find(doc => doc.slug === slug);
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const groups = docsGroups.map(group => ({
    ...group,
    entries: group.entries.filter(item => words.every(word => searchIndex.get(item.slug).includes(word))),
  })).filter(group => group.entries.length);
  const results = groups.reduce((count, group) => count + group.entries.length, 0);
  usePageTitle(entry?.title || 'Documentation', entry?.summary || intro);

  if (slug && !entry) return <NotFound />;

  return <>
    <PageIntro label={entry ? 'Documentation' : undefined} title={entry?.title || 'Documentation'} summary={entry?.summary || intro}>
      {entry
        ? <Link className="text-link" to="/docs" onClick={() => setQuery('')}>Documentation overview</Link>
        : <><Link className="button button-yellow" to="/docs/installation">Start the quickstart</Link><Link className="button button-white" to="/docs/api-reference">View API reference</Link></>}
    </PageIntro>
    <div className="wrap docs-layout">
      <Navigation query={query} onQueryChange={setQuery} groups={groups} results={results} expanded={expanded} onExpandedChange={setExpanded} />
      {entry ? <DocArticle entry={entry} /> : <Overview groups={groups} query={query} />}
    </div>
  </>;
}
