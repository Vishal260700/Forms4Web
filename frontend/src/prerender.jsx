import { renderToString } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { docsEntries } from './content/docs.js';
import { policies } from './content/policies.js';
import { collections, NotFound } from './marketing/Catalog.jsx';
import Home from './marketing/Home.jsx';
import PublicLayout from './marketing/PublicLayout.jsx';
import PublicPages from './marketing/PublicPages.jsx';
import { ToastProvider } from './product/Toast.jsx';

export { providerDestination } from './content/public-brand.js';

const standalonePages = [
  ['/features', 'Features', 'Explore the Forms4Web API, inbox, email delivery, spam controls, and integrations.'],
  ['/pricing', 'Pricing', 'Compare Forms4Web plans, submission allowances, inbox history, storage retention, and team features.'],
  ['/docs', 'Documentation', 'Learn how to set up website forms, handle submissions, and automate delivery with Forms4Web.'],
  ['/help', 'Help and support', 'Find documentation, troubleshoot a form, or contact support.'],
  ['/contact', 'Contact us', 'Ask about Forms4Web, your account, or billing.'],
  ['/feedback', 'Submit feedback', 'Tell us what would make Forms4Web easier to use.'],
  ['/feedback/board', 'Feedback board', 'See approved ideas for Forms4Web, follow their progress, and vote for improvements you would use.'],
  ['/report-abuse', 'Report abuse', 'Tell us about suspected misuse of Forms4Web.'],
  ['/status', 'Service status', 'Check the latest Forms4Web service health.'],
  ['/updates', 'Updates and social', 'Find Forms4Web articles, service status, and feedback channels.'],
];

export const pages = [
  ['/', 'Forms4Web — Website forms, straight to your inbox', 'Connect an HTML, JavaScript, or React form to Forms4Web. Get submissions by email and manage messages in your dashboard.'],
  ...standalonePages,
  ...Object.entries(policies).map(([slug, policy]) => [`/${slug}`, policy.title, policy.summary]),
  ...Object.entries(collections).flatMap(([name, collection]) => [
    [`/${name}`, collection.title, collection.detail],
    ...collection.entries.map(entry => [`/${name}/${entry.slug}`, entry.title, entry.summary]),
  ]),
  ...docsEntries.map(entry => [`/docs/${entry.slug}`, entry.title, entry.summary || entry.description]),
  ['/404', 'Page not found', 'We couldn’t find that Forms4Web page.'],
];

export function render(path) {
  return renderToString(<StaticRouter location={path}>
    <ToastProvider>
      <Routes><Route element={<PublicLayout />}>
        <Route index element={<Home />} />
        <Route path="404" element={<NotFound />} />
        <Route path="*" element={<PublicPages />} />
      </Route></Routes>
    </ToastProvider>
  </StaticRouter>);
}
