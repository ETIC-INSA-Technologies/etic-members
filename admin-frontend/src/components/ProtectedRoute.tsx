import { useRef } from "react";
import { createPath, Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { CenteredScreen, Loading } from "@etic-insa/ui";
import { loginSearchForNext, loginSearchForProtectedPage } from "../utils/ssoResume";

/**
 * Le garde des routes authentifiées.
 *
 * Une session **expirée en cours de route** ne passe pas par ici : `AuthContext` garde `me` et
 * lève `sessionExpired`, et affiche un dialogue de reconnexion *par-dessus* la page. Rediriger
 * vers /login démonterait la page — et un import ou une passation en préparation part alors avec
 * ses lignes, qui n'existent nulle part ailleurs. Ce composant ne renvoie donc au login que
 * lorsqu'il n'y a pas (ou plus) de session.
 *
 * La reprise SSO suit jusqu'au login : l'API tient une reprise sur `/profile?resume=…` (profil
 * incomplet), et la perdre ici renverrait un login satellite sur ETIC Members. Seul `resume`
 * passe, normalisé et sans `_profile_prompted` — ce marqueur sauterait l'invite de profil au
 * retour alors qu'elle n'a pas été montrée à la session qui va s'ouvrir.
 *
 * Sans reprise SSO, c'est la page demandée qui suit (`next`) : un lien profond ouvert sans session,
 * ou un jeton mort au rechargement, y revient après le login. Pas après une **déconnexion** (session
 * ouverte puis fermée sous nos yeux) : le compte suivant n'a rien à faire sur la page du précédent,
 * et n'a peut-être pas le droit de la voir. D'où `hadSession` : la déconnexion ne navigue pas
 * d'elle-même (celle d'un autre onglet n'a même personne pour le faire), c'est la redirection
 * ci-dessous qui s'en charge — ce composant est donc le seul à voir la transition.
 */
export function ProtectedRoute() {
  const { isAuthenticated, isLoading } = useAuth();
  const location = useLocation();
  const hadSession = useRef(false);
  if (isAuthenticated) hadSession.current = true;

  if (isLoading) {
    return (
      <CenteredScreen>
        <Loading libelle="Vérification de la session…" />
      </CenteredScreen>
    );
  }

  if (!isAuthenticated) {
    const search =
      loginSearchForProtectedPage(location.search) ||
      (hadSession.current ? "" : loginSearchForNext(createPath(location)));
    return <Navigate to={{ pathname: "/login", search }} replace />;
  }

  return <Outlet />;
}
