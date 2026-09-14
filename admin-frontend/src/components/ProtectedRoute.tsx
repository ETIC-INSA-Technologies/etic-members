import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Loading } from "./Loading";
import { loginSearchForProtectedPage } from "../utils/ssoResume";

/**
 * Le garde des routes authentifiées.
 *
 * Une session **expirée en cours de route** ne passe pas par ici : `AuthContext` garde `me` et
 * lève `sessionExpired`, et affiche un dialogue de reconnexion *par-dessus* la page. Rediriger
 * vers /login démonterait la page — et un import ou une passation en préparation part alors avec
 * ses lignes, qui n'existent nulle part ailleurs. Ce composant ne renvoie donc au login que
 * lorsqu'il n'y a jamais eu de session.
 *
 * La reprise SSO suit jusqu'au login : l'API tient une reprise sur `/profile?resume=…` (profil
 * incomplet), et la perdre ici renverrait un login satellite sur ETIC Members. Seul `resume`
 * passe, normalisé et sans `_profile_prompted` — ce marqueur sauterait l'invite de profil au
 * retour alors qu'elle n'a pas été montrée à la session qui va s'ouvrir.
 */
export function ProtectedRoute() {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="login-screen">
        <Loading label="Vérification de la session…" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to={{ pathname: "/login", search: loginSearchForProtectedPage(location.search) }} replace />;
  }

  return <Outlet />;
}
