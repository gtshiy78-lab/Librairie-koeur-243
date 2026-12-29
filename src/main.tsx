import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

const StoreApp = lazy(() => import('./App.tsx'));
const AdminPortal = lazy(() => import('./components/AdminPortal.tsx'));

const pathname = window.location.pathname;
const isAdminRoute =
  pathname === '/administration' || pathname.startsWith('/administration/');

if (!isAdminRoute) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <Suspense
      fallback={
        <div className="min-h-dvh bg-paper text-navy flex items-center justify-center p-4 text-sm font-medium">
          Chargement...
        </div>
      }
    >
      {isAdminRoute ? <AdminPortal /> : <StoreApp />}
    </Suspense>
  </ErrorBoundary>,
);
