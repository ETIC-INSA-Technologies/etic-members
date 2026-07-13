import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { AuthCallbackPage } from "./pages/AuthCallbackPage";
import { AuthorizePage } from "./pages/AuthorizePage";
import { MembersListPage } from "./pages/members/MembersListPage";
import { FunctionalAccountsPage } from "./pages/members/FunctionalAccountsPage";
import { MemberDetailPage } from "./pages/members/MemberDetailPage";
import { MemberImportPage } from "./pages/members/import/MemberImportPage";
import { ProfilePage } from "./pages/profile/ProfilePage";
import { GroupsListPage } from "./pages/groups/GroupsListPage";
import { GroupDetailPage } from "./pages/groups/GroupDetailPage";
import { PermissionsListPage } from "./pages/permissions/PermissionsListPage";
import { ApplicationsListPage } from "./pages/applications/ApplicationsListPage";
import { MandatePage } from "./pages/mandate/MandatePage";
import { HandoverPage } from "./pages/mandate/handover/HandoverPage";
import { PolesPage } from "./pages/poles/PolesPage";
import { LogsPage } from "./pages/logs/LogsPage";
import { ServerPage } from "./pages/server/ServerPage";
import { SettingsPage } from "./pages/settings/SettingsPage";
import { NotFoundPage } from "./pages/NotFoundPage";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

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

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            {/* SSO entry for satellite apps — handles the anonymous case itself. */}
            <Route path="/authorize" element={<AuthorizePage />} />

            <Route element={<ProtectedRoute />}>
              <Route element={<Layout />}>
                <Route path="/" element={<HomeRedirect />} />
                <Route path="/members" element={<MembersListPage />} />
                {/* Declared before /members/:id so "import" is not read as a member id. */}
                <Route path="/members/import" element={<MemberImportPage />} />
                <Route path="/functional-accounts" element={<FunctionalAccountsPage />} />
                <Route path="/members/:id" element={<MemberDetailPage />} />
                {/* Any authenticated member: no permission guard (see backend GET /me). */}
                <Route path="/profile" element={<ProfilePage />} />
                <Route path="/groups" element={<GroupsListPage />} />
                <Route path="/groups/:id" element={<GroupDetailPage />} />
                <Route path="/permissions" element={<PermissionsListPage />} />
                <Route path="/applications" element={<ApplicationsListPage />} />
                <Route path="/mandate" element={<MandatePage />} />
                <Route path="/mandate/handover" element={<HandoverPage />} />
                <Route path="/poles" element={<PolesPage />} />
                <Route path="/logs" element={<LogsPage />} />
                <Route path="/server" element={<ServerPage />} />
                <Route path="/settings" element={<SettingsPage />} />
              </Route>
            </Route>

            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
