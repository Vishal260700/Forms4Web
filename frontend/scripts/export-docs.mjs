import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { docsEntries, docsGroups, sectionId } from '../src/content/docs.js';

const outputDirectory = new URL('../../docs/', import.meta.url);
function readOrigin(name, fallback) {
  const url = URL.parse(process.env[name]?.trim() || fallback);
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be a bare HTTPS origin.`);
  }
  return url.origin;
}
const publicOrigin = readOrigin('VITE_FORMS4WEB_PUBLIC_ORIGIN', 'https://forms4web.io');
const appOrigin = readOrigin('VITE_FORMS4WEB_APP_ORIGIN', publicOrigin);
const apiOrigin = readOrigin('VITE_FORMS4WEB_API_ORIGIN', publicOrigin);

const languages = {
  HTML: 'html',
  'HTML and JavaScript': 'html',
  JavaScript: 'javascript',
  JSON: 'json',
  Shell: 'bash',
};
const articlesBySlug = new Map(docsEntries.map(entry => [entry.slug, entry]));

function markdownText(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/[\\`*_\[\]]/g, '\\$&');
}

function link(label, href) {
  const internal = /^\/docs(?:\/([^/#]+))?(?:#([^#]+))?$/.exec(href);
  const text = markdownText(label);
  if (internal) {
    const [, slug, anchor] = internal;
    const article = slug ? articlesBySlug.get(slug) : undefined;
    if ((slug && !article) || (anchor && !article?.sections.some(section => sectionId(section.title) === anchor))) {
      throw new Error(`Unknown documentation target ${href}`);
    }
    const target = (article ? `${article.slug}.md` : 'README.md') + (anchor ? `#${anchor}` : '');
    return `[${text}](${target})`;
  }
  const origin = /^\/app(?:[/?#]|$)/.test(href) ? appOrigin : publicOrigin;
  const target = href.startsWith('/') ? origin + href : href;
  return `[${text}](<${target}>)`;
}

function frontmatter(summary, root = false) {
  const location = root ? '\nslug: /\nsidebar_label: Overview' : '';
  return `---\ndescription: ${JSON.stringify(summary)}${location}\n---`;
}

function table({ headers, rows }) {
  const line = cells => `| ${cells.join(' | ')} |`;
  const cell = value => markdownText(value).replaceAll('|', '\\|');
  const cells = rows.map(([label, ...details]) => line([`\`${label.replaceAll('|', '\\|')}\``, ...details.map(cell)]));
  return [line(headers.map(cell)), line(headers.map(() => '---')), ...cells].join('\n');
}

function renderSection(section) {
  const anchor = sectionId(section.title);
  const blocks = [
    `## ${markdownText(section.title)} {#${anchor}}`,
    ...section.paragraphs.map(markdownText),
  ];
  if (section.code) {
    const language = languages[section.language];
    if (!language) throw new Error(`Unknown snippet language ${section.language}`);
    const snippet = section.code.replaceAll('__FORMS4WEB_ORIGIN__', apiOrigin);
    blocks.push(`\`\`\`${language}\n${snippet}\n\`\`\``);
  }
  if (section.table) blocks.push(table(section.table));
  if (section.links) blocks.push(section.links.map(([label, href]) => `* ${link(label, href)}`).join('\n'));
  return blocks.join('\n\n');
}

function renderArticle(article) {
  const summary = article.summary || article.description;
  return [frontmatter(summary), `# ${markdownText(article.title)}`, ...article.sections.map(renderSection)].join('\n\n') + '\n';
}

const summary = 'Set up a form, find API details, and connect the website tools you already use.';
const overview = [
  frontmatter(summary, true),
  '# Forms4Web documentation',
  'Connect a form on your website to an inbox, email notifications, and optional integrations.',
  ...docsGroups.flatMap(group => [
    `## ${group.title}`,
    group.entries.map(article => `* [${article.title}](${article.slug}.md) — ${markdownText(article.summary || article.description)}`).join('\n'),
  ]),
].join('\n\n') + '\n';

const files = new Map([
  ['README.md', overview],
  ...docsEntries.map(article => [`${article.slug}.md`, renderArticle(article)]),
]);

if (process.argv[2] === '--check') {
  const stale = [];
  for (const [name, expected] of files) {
    const current = await readFile(new URL(name, outputDirectory), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (current !== expected) stale.push(name);
  }
  if (stale.length) throw new Error(`Regenerate the documentation: ${stale.join(', ')}`);
  console.log(`Verified ${docsEntries.length} guides and the documentation overview.`);
} else {
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all([...files].map(([name, content]) => writeFile(new URL(name, outputDirectory), content)));
  console.log(`Exported ${docsEntries.length} guides and the documentation overview.`);
}
