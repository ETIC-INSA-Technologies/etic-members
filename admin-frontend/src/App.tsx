import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { creerQueryClient } from "@etic-insa/auth";
import { LienProvider } from "@etic-insa/ui";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { RouterLink } from "./components/RouterLink";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { AuthCallbackPage } from "./pages/AuthCallbackPage";
import { SwitchAccountPage } from "./pages/SwitchAccountPage";
import { MembersListPage } from "./pages/members/MembersListPage";
import { FunctionalAccountsPage } from "./pages/members/FunctionalAccountsPage";
import { MemberDetailPage } from "./pages/members/MemberDetailPage";
import { MemberImportPage } from "./pages/members/import/MemberImportPage";
import { ProfilePage } from "./pages/profile/ProfilePage";
import { GroupsListPage } from "./pages/groups/GroupsListPage";
import { GroupDetailPage } from "./pages/groups/GroupDetailPage";
import { PermissionsListPage } from "./pages/permissions/PermissionsListPage";
import { ApplicationsListPage } from "./pages/applications/ApplicationsListPage";
import { ApplicationDetailPage } from "./pages/applications/ApplicationDetailPage";
import { MandatePage } from "./pages/mandate/MandatePage";
import { HandoverPage } from "./pages/mandate/handover/HandoverPage";
import { PolesPage } from "./pages/poles/PolesPage";
import { LogsPage } from "./pages/logs/LogsPage";
import { ServerPage } from "./pages/server/ServerPage";
import { SettingsPage } from "./pages/settings/SettingsPage";
import { NotFoundPage } from "./pages/NotFoundPage";

// Politique commune des applications ETIC (une nouvelle tentative, plus jamais sur un refus 4xx
// — 429 compris, qui était retenté ; mutations jamais rejouées), sauf la fraîcheur : une page
// relit ses données à chaque ouverture, comme avant, pour voir aussitôt ce qu'un autre
// administrateur a changé.
const queryClient = creerQueryClient({ staleTime: 0 });

/**
 * Landing route. "Comptes membres" is the natural home of an administrator, but a member
 * without `members.read` would only be greeted by a permission error there. Send them to
 * "Mon profil" instead — the one page every authenticated member can open.
 *
 * Rendered under `ProtectedRoute`, so `me` is already loaded and `hasPermission` is final.
 */
function HomeRedirect() {
  const { hasPermission } = useAuth();
  const home = hasPermission("eticmembers.members.read") ? "/members" : "/profile";
  return <Navigate to={home} replace />;
}

/**
 * Les fournisseurs qui doivent voir le routeur : l'authentification navigue, et les liens de la
 * bibliothèque (`ButtonLink`, `DetailHeader`…) passent par le routeur au lieu de recharger la page.
 */
function Root() {
  return (
    <LienProvider lien={RouterLink}>
      <AuthProvider>
        <Outlet />
      </AuthProvider>
    </LienProvider>
  );
}

/**
 * Le filet des erreurs de rendu, monté *sous* le Layout : une page qui lève garde la barre de
 * navigation et laisse le reste de l'application utilisable, au lieu de vider tout le DOM.
 * Remonté à chaque changement de route, sans quoi une page cassée le resterait pour la session.
 */
function PageBoundary() {
  const location = useLocation();
  return (
    <ErrorBoundary resetKey={location.pathname} scope="la page">
      <Outlet />
    </ErrorBoundary>
  );
}

// Routeur « data » (et non `<BrowserRouter>`) : c'est ce que réclame `useBlocker`, par lequel les
// formulaires modifiés (paramètres…) retiennent une navigation qui perdrait la saisie.
const router = createBrowserRouter([
  {
    element: <Root />,
    children: [
      { path: "/login", element: <LoginPage /> },
      { path: "/auth/callback", element: <AuthCallbackPage /> },
      { path: "/switch-account", element: <SwitchAccountPage /> },
      {
        element: <ProtectedRoute />,
        children: [
          {
            element: <Layout />,
            children: [
              {
                element: <PageBoundary />,
                children: [
                  { path: "/", element: <HomeRedirect /> },
                  { path: "/members", element: <MembersListPage /> },
                  // Declared before /members/:id so "import" is not read as a member id.
                  { path: "/members/import", element: <MemberImportPage /> },
                  { path: "/functional-accounts", element: <FunctionalAccountsPage /> },
                  { path: "/members/:id", element: <MemberDetailPage /> },
                  // Any authenticated member: no permission guard (see backend GET /me).
                  { path: "/profile", element: <ProfilePage /> },
                  { path: "/groups", element: <GroupsListPage /> },
                  { path: "/groups/:id", element: <GroupDetailPage /> },
                  { path: "/permissions", element: <PermissionsListPage /> },
                  { path: "/applications", element: <ApplicationsListPage /> },
                  { path: "/applications/:id", element: <ApplicationDetailPage /> },
                  { path: "/mandate", element: <MandatePage /> },
                  { path: "/mandate/handover", element: <HandoverPage /> },
                  { path: "/poles", element: <PolesPage /> },
                  { path: "/logs", element: <LogsPage /> },
                  { path: "/server", element: <ServerPage /> },
                  { path: "/settings", element: <SettingsPage /> },
                ],
              },
            ],
          },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

export default App;
