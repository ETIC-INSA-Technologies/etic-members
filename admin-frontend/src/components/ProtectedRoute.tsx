import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { Loading } from "./Loading";

/**
 * Le garde des routes authentifiées.
 *
 * Une session **expirée en cours de route** ne passe pas par ici : `AuthContext` garde `me` et
 * lève `sessionExpired`, et affiche un dialogue de reconnexion *par-dessus* la page. Rediriger
 * vers /login démonterait la page — et un import ou une passation en préparation part alors avec
 * ses lignes, qui n'existent nulle part ailleurs. Ce composant ne renvoie donc au login que
 * lorsqu'il n'y a jamais eu de session.
 */
export function ProtectedRoute() {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="login-screen">
        <Loading label="Vérification de la session…" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
}
