import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
import Home from './marketing/Home.jsx';
import PublicLayout from './marketing/PublicLayout.jsx';
import { ToastProvider } from './product/Toast.jsx';
import { workspaceDestination } from './public-origin.js';
import './styles.css';

// Public routes and the account application load independently of the homepage.
const PublicPages = lazy(() => import('./marketing/PublicPages.jsx'));
const ProductApp = lazy(() => import('./product/ProductApp.jsx'));

function Loading() {
  return <p className="page-loading" role="status">Loading Forms4Web…</p>;
}

function WorkspaceRoute() {
  const { pathname, search, hash } = useLocation();
  const destination = workspaceDestination(pathname + search + hash);
  useEffect(() => { if (destination) window.location.replace(destination); }, [destination]);
  return destination ? <p className="page-loading"><a href={destination}>Open your workspace</a></p> : <ProductApp />;
}

createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <ToastProvider>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/app/*" element={<WorkspaceRoute />} />
          <Route element={<PublicLayout />}>
            <Route index element={<Home />} />
            <Route path="*" element={<PublicPages />} />
          </Route>
        </Routes>
      </Suspense>
    </ToastProvider>
  </BrowserRouter>,
);
