const docsOrigin = process.env.VITE_FORMS4WEB_DOCS_URL || 'https://docs.bitebrake.com';
const publicOrigin = process.env.VITE_FORMS4WEB_PUBLIC_ORIGIN || 'https://bitebrake.com';
const appOrigin = process.env.VITE_FORMS4WEB_APP_ORIGIN || 'https://app.bitebrake.com';

export default {
  title: 'Forms4Web Docs',
  url: docsOrigin,
  baseUrl: '/',
  favicon: 'favicon.svg',
  trailingSlash: false,
  onBrokenLinks: 'throw',
  markdown: {
    format: 'detect',
    hooks: { onBrokenMarkdownLinks: 'throw' },
  },
  presets: [
    ['classic', {
      docs: {
        path: '.',
        include: ['*.md'],
        routeBasePath: '/',
        sidebarPath: './sidebars.js',
      },
      blog: false,
      pages: false,
      theme: { customCss: './src/custom.css' },
    }],
  ],
  themeConfig: {
    navbar: {
      title: 'Forms4Web Docs',
      logo: { alt: '', src: 'favicon.svg' },
      items: [
        { to: '/installation', label: 'Quickstart', position: 'left' },
        { to: '/api-reference', label: 'API reference', position: 'left' },
        { href: publicOrigin, label: 'Website', position: 'right' },
        { href: appOrigin + '/app', label: 'Dashboard', position: 'right' },
      ],
    },
  },
};
