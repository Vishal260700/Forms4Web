import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { docsEntries } from '../content/docs.js';
import { providerDestination } from '../content/public-brand.js';
import { CatalogDetail, CatalogIndex, collections, NotFound, PageIntro } from './Catalog.jsx';
import { CompanyForm, Help, PolicyPage, Status, Updates } from './Company.jsx';
import FeedbackBoard from './FeedbackBoard.jsx';
import { Features, Pricing } from './Plans.jsx';
import Docs from './Docs.jsx';
import './public-pages.css';

function HelpRoute() {
  const [params] = useSearchParams();
  return params.get('contact') === 'true' ? <CompanyForm type="contact" /> : <Help />;
}

function WorkspaceAlias({ path }) {
  const { search, hash } = useLocation();
  return <Navigate to={path + search + hash} replace />;
}

function ProviderRoute({ title, provider, children }) {
  const { pathname, hash } = useLocation();
  const { slug } = useParams();
  const href = !slug || docsEntries.some(entry => entry.slug === slug)
    ? providerDestination(pathname + (provider ? '' : hash)) : undefined;
  useEffect(() => { if (href) window.location.replace(href); }, [href]);
  if (!href) return children;

  return <PageIntro title={title} summary={provider ? `Forms4Web uses ${provider} for ${title.toLowerCase()}.` : undefined}>
    <a className="button button-yellow" href={href} rel="noreferrer">Open {title.toLowerCase()}</a>
  </PageIntro>;
}

export default function PublicPages() {
  return <Routes>
    <Route path="features" element={<Features />} />
    <Route path="pricing" element={<Pricing />} />
    <Route path="upgrade" element={<WorkspaceAlias path="/app/billing" />} />
    <Route path="login" element={<WorkspaceAlias path="/app/login" />} />
    <Route path="docs" element={<ProviderRoute title="Documentation"><Docs /></ProviderRoute>} />
    <Route path="docs/:slug" element={<ProviderRoute title="Documentation"><Docs /></ProviderRoute>} />
    {Object.keys(collections).flatMap(collection => [
      <Route key={collection} path={collection} element={<CatalogIndex key={collection} collection={collection} />} />,
      <Route key={`${collection}-detail`} path={`${collection}/:slug`} element={<CatalogDetail collection={collection} />} />,
    ])}
    <Route path="help" element={<HelpRoute />} />
    <Route path="contact" element={<CompanyForm type="contact" />} />
    <Route path="feedback" element={<CompanyForm key="feedback" type="feedback" />} />
    <Route path="feedback/board" element={<FeedbackBoard />} />
    <Route path="report-abuse" element={<CompanyForm key="abuse" type="abuse" />} />
    <Route path="status" element={<ProviderRoute title="Service status" provider="Better Stack"><Status /></ProviderRoute>} />
    <Route path="updates" element={<Updates />} />
    {['terms', 'privacy', 'acceptable-use', 'dpa'].map(policy => <Route key={policy} path={policy} element={<PolicyPage policy={policy} />} />)}
    <Route path="*" element={<NotFound />} />
  </Routes>;
}
