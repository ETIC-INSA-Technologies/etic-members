import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CenteredScreen,
  ErrorBanner,
  Loading,
} from "@etic-insa/ui";
import { AccountSessionExpiredError, useAuth } from "../auth/AuthContext";
import { startGoogleLogin } from "../auth/googleAuth";
import { useOncePerPageShow } from "../hooks/useOncePerPageShow";

/**
 * Passage à un autre compte (`navigate("/switch-account", { state: { memberId } })`), ou
 * reconnexion à celui-ci s'il est déconnecté.
 *
 * Une page à part, et non un appel depuis le menu : y aller est une navigation, qu'un formulaire
 * modifié retient (`useBlocker`) avant que sa saisie soit perdue, et la page quittée n'est pas
 * rechargée au nom du nouveau compte. Le compte est dans l'état de navigation, pas dans l'URL : un
 * lien ne peut pas faire changer de compte.
 */
export function SwitchAccountPage() {
  const { me, isLoading, switchAccount } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<unknown>(null);
  const claimSwitch = useOncePerPageShow();

  const memberId = (location.state as { memberId?: string } | null)?.memberId;
  const done = !memberId || me?.member_id === memberId;

  useEffect(() => {
    if (isLoading || done || !claimSwitch()) return;
    switchAccount(memberId).catch((err) => {
      if (!(err instanceof AccountSessionExpiredError) || !err.account) return setError(err);
      // Le compte est déconnecté : le choisir, c'est s'y reconnecter. Google revient sur l'accueil,
      // avec ce compte actif et celui d'aujourd'hui en attente.
      const { persist, email } = err.account;
      return startGoogleLogin(persist, null, null, { email, replace: true }).catch(setError);
    });
  }, [isLoading, done, memberId, claimSwitch, switchAccount]);

  // L'accueil du compte choisi : la page d'où l'on vient n'est peut-être pas à lui.
  if (!isLoading && done) return <Navigate to="/" replace />;

  return (
    <CenteredScreen>
      {error ? (
        <Card className="w-full max-w-sm">
          <CardHeader>
            <h1 className="text-xl font-semibold">Changement de compte impossible</h1>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <ErrorBanner erreur={error} />
            <Button variant="outline" onClick={() => navigate("/", { replace: true })}>
              Garder le compte actuel
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Loading libelle="Changement de compte…" />
      )}
    </CenteredScreen>
  );
}
