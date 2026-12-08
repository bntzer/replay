import { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useNavigate, useParams } from 'react-router';
import { canAdminister } from '@replay/shared';
import { AuthProvider, extractInviteCode, preferredLibrary, rememberLibrary, useAuth } from './auth/AuthProvider.tsx';
import { EmailLinkPage } from './auth/EmailLinkPage.tsx';
import { NotInvitedPage } from './auth/NotInvitedPage.tsx';
import { SignInPage } from './auth/SignInPage.tsx';
import { LibraryProvider, useLibrary } from './data/LibraryProvider.tsx';
import { PeoplePage } from './people/PeoplePage.tsx';
import { PersonPage } from './people/PersonPage.tsx';
import { ReviewPage } from './people/ReviewPage.tsx';
import { EventPage, FavoritesPage } from './stream/ItemsPages.tsx';
import { StreamPage } from './stream/StreamPage.tsx';
import { Spinner } from './ui.tsx';
import { UploadPanel } from './upload/UploadPanel.tsx';
import { UploadProvider } from './upload/UploadProvider.tsx';

const AdminPage = lazy(() => import('./admin/AdminPage.tsx').then((module) => ({ default: module.AdminPage })));
const CleanupPage = lazy(() => import('./cleanup/CleanupPage.tsx').then((module) => ({ default: module.CleanupPage })));
// Temporary, while the family archive is imported.
const ImportPage = lazy(() => import('./admin/ImportPage.tsx').then((module) => ({ default: module.ImportPage })));

const FullPageSpinner = () => (
  <div className="flex min-h-dvh items-center justify-center">
    <Spinner />
  </div>
);

/** Remembers the invite from the link, then carries on to sign-in or the library. */
function InviteRoute() {
  const { code = '' } = useParams();
  const { acceptInvite } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const valid = extractInviteCode(code);
    if (valid) acceptInvite(valid);
    navigate('/', { replace: true });
  }, [code, acceptInvite, navigate]);

  return <FullPageSpinner />;
}

/** Everything inside is for members of a library only. */
function MemberGate() {
  const { state, redeeming } = useAuth();
  const navigate = useNavigate();
  const libs = state.status === 'signedIn' ? state.libs : null;
  const [chosen, setChosen] = useState<string | null>(null);

  if (state.status === 'loading') return <FullPageSpinner />;
  if (state.status === 'signedOut') return <SignInPage />;
  if (redeeming) return <FullPageSpinner />;

  // The one picked this visit, while it is still theirs; otherwise the one used last, or the first.
  const libraryId = chosen && libs && chosen in libs ? chosen : preferredLibrary(libs ?? {});
  if (!libs || !libraryId) return <NotInvitedPage email={state.user.email} />;

  return (
    // Keyed so that one person's library, or one family's, never shows through into the next.
    <LibraryProvider
      key={`${state.user.uid}:${libraryId}`}
      user={state.user}
      libs={libs}
      libraryId={libraryId}
      onSwitch={(id) => {
        rememberLibrary(id);
        setChosen(id);
        navigate('/');
      }}
    >
      <UploadProvider>
        <Suspense fallback={<FullPageSpinner />}>
          <Outlet />
        </Suspense>
        <UploadPanel />
      </UploadProvider>
    </LibraryProvider>
  );
}

function AdminOnly({ page: AdminOnlyPage = AdminPage }: { page?: React.ComponentType }) {
  const { role } = useLibrary();
  return canAdminister(role) ? <AdminOnlyPage /> : <Navigate to="/" replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/invite/:code" element={<InviteRoute />} />
          <Route path="/signin/email" element={<EmailLinkPage />} />
          <Route element={<MemberGate />}>
            <Route index element={<StreamPage />} />
            <Route path="event/:key" element={<EventPage />} />
            <Route path="favorites" element={<FavoritesPage />} />
            <Route path="people" element={<PeoplePage />} />
            <Route path="people/:id" element={<PersonPage />} />
            <Route path="people/:id/review" element={<ReviewPage />} />
            <Route path="admin" element={<AdminOnly />} />
            <Route path="import" element={<AdminOnly page={ImportPage} />} />
            <Route path="cleanup" element={<AdminOnly page={CleanupPage} />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
