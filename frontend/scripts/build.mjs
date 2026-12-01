import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, loadEnv } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const dist = resolve(root, 'dist');
const temporary = resolve(root, '.prerender');
const encode = text => String(text).replace(/[&<>"']/g, token => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[token]);
const env = loadEnv('production', root, 'VITE_');
function readOrigin(name) {
  if (!env[name]) return undefined;
  const url = URL.parse(env[name]);
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`${name} must be a bare HTTPS origin.`);
  }
  return url.origin;
}

const origin = readOrigin('VITE_FORMS4WEB_PUBLIC_ORIGIN');
readOrigin('VITE_FORMS4WEB_APP_ORIGIN');
readOrigin('VITE_FORMS4WEB_API_ORIGIN');

await build({ root, build: { manifest: true } });
try {
  await build({ root, build: { ssr: 'src/prerender.jsx', outDir: temporary, emptyOutDir: true, copyPublicDir: false } });
  const { pages, render, providerDestination } = await import(pathToFileURL(resolve(temporary, 'prerender.js')).href);
  const shell = await readFile(resolve(dist, 'index.html'), 'utf8');
  const manifest = JSON.parse(await readFile(resolve(dist, '.vite/manifest.json'), 'utf8'));
  const pageStyles = manifest['src/marketing/PublicPages.jsx']?.css ?? [];
  const styleLinks = pageStyles.map(file => `<link rel="stylesheet" href="/${encode(file)}" />`).join('\n    ');
  const metadata = (title, description, canonical, noindex = false) => [
    `<title>${encode(title)}</title>`,
    `<meta name="description" content="${encode(description)}" />`,
    canonical && `<link rel="canonical" href="${encode(canonical)}" />`,
    noindex && '<meta name="robots" content="noindex, follow" />',
    canonical && `<meta property="og:url" content="${encode(canonical)}" />`,
    `<meta property="og:title" content="${encode(title)}" />`,
    `<meta property="og:description" content="${encode(description)}" />`,
  ].filter(Boolean).join('\n    ');
  const replaceMetadata = (title, description, canonical, noindex, surface = 'website') => shell
    .replace(/<title>[^<]*<\/title>/, '')
    .replace(/<meta name="forms4web-surface"[^>]*>/, `<meta name="forms4web-surface" content="${surface}" />`)
    .replace(/<meta name="description"[^>]*>/, () => metadata(title, description, canonical, noindex));

  const routes = {};
  const providerRedirects = {};
  for (const [path, title, description] of pages) {
    if (!/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/.test(path) || Object.hasOwn(routes, path)) throw new Error(`Invalid or duplicate route ${path}`);
    if (!title || !description) throw new Error(`Missing metadata at ${path}`);
    const file = path === '/' ? 'index.html' : `pages${path}.html`;
    routes[path] = file;
    const fullTitle = path === '/' ? title : `${title} · Forms4Web`;
    const hosted = providerDestination(path);
    if (hosted) providerRedirects[path] = hosted;
    const canonical = hosted || (origin && path !== '/404' ? origin + path : undefined);
    const html = replaceMetadata(fullTitle, description, canonical, path === '/404' || Boolean(hosted))
      .replace('</head>', () => path === '/' ? '</head>' : `    ${styleLinks}\n  </head>`)
      .replace('<div id="root"></div>', () => `<div id="root">${render(path)}</div>`);
    await mkdir(dirname(resolve(dist, file)), { recursive: true });
    await writeFile(resolve(dist, file), html);
  }

  await Promise.all([
    writeFile(resolve(dist, 'app.html'), replaceMetadata('Workspace · Forms4Web', 'Manage your website forms.', undefined, true, 'dashboard')),
    writeFile(resolve(dist, 'routes.json'), JSON.stringify(routes, null, 2) + '\n'),
    writeFile(resolve(dist, '.vite/provider-redirects.json'), JSON.stringify(providerRedirects, null, 2) + '\n'),
    writeFile(resolve(dist, 'robots.txt'), ['User-agent: *', 'Disallow: /app', 'Disallow: /api', 'Disallow: /pages/', origin && `Sitemap: ${origin}/sitemap.xml`, ''].filter(line => line !== undefined).join('\n')),
    ...(origin ? [writeFile(resolve(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.filter(([path]) => path !== '/404' && !Object.hasOwn(providerRedirects, path)).map(([path]) => `  <url><loc>${encode(origin + path)}</loc></url>`).join('\n')}\n</urlset>\n`)] : []),
  ]);
  console.log(`Pre-rendered ${Object.keys(routes).length} public pages.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
