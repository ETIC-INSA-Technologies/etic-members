import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { ssoApi } from "../api/sso";
import { ErrorBanner } from "../components/ErrorBanner";
import { Loading } from "../components/Loading";
import { Button } from "../components/Button";
import { ProfileCompletionDialog } from "../components/ProfileCompletionDialog";
import {
  isProfilePromptDismissed,
  shouldPromptProfileCompletion,
} from "../utils/profileCompletion";
import { clearAuthorizeAttempts, registerAuthorizeAttempt } from "../utils/ssoLoopGuard";

/** sessionStorage key holding the /authorize URL to resume after a login round-trip. */
export const SSO_RESUME_KEY = "etic_sso_resume";

/**
 * SSO entry point for satellite applications: `/authorize?app=…&redirect_uri=…&state=…`.
 *
 * With a session, asks the backend for a one-time code and forwards the browser to the
 * satellite's whitelisted redirect_uri. Without one, stashes the full URL and sends the
 * user through the normal Google login; AuthCallbackPage resumes here afterwards.
 *
 * Deliberately outside ProtectedRoute (it handles the anonymous case itself) and without
 * any consent screen: satellites are internal, trusted applications.
 */
export function AuthorizePage() {
  const { me, isAuthenticated, isLoading, hasPermission } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const [appName, setAppName] = useState<string | null>(null);
  const [profilePromptClosed, setProfilePromptClosed] = useState(isProfilePromptDismissed);
  const ran = useRef(false);

  const params = new URLSearchParams(window.location.search);
  const appCode = params.get("app");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state");
  const paramsValid = !!appCode && !!redirectUri;

  // A login towards a satellite is a login like any other: if required profile info is
  // missing, hold the redirection and open the completion dialog first. Its logout button
  // drops the session, which re-enters the anonymous branch below (stash + /login).
  const needsProfile =
    isAuthenticated && !profilePromptClosed && shouldPromptProfileCompletion(me, hasPermission);

  useEffect(() => {
    if (isLoading || !paramsValid || ran.current) return;

    if (!isAuthenticated) {
      // Remember where to come back to, then run the normal login flow.
      sessionStorage.setItem(SSO_RESUME_KEY, window.location.pathname + window.location.search);
      navigate("/login", { replace: true });
      return;
    }

    if (needsProfile) return; // resumes once the dialog is saved or ignored

    ran.current = true;
    sessionStorage.removeItem(SSO_RESUME_KEY);

    // Le satellite nous a déjà renvoyés ici plusieurs fois de suite : il ne parvient pas à
    // ouvrir sa session et le va-et-vient ne s'arrêtera pas tout seul (cf. ssoLoopGuard).
    if (registerAuthorizeAttempt(appCode)) {
      setError(
        new Error(
          `Redirections en boucle avec l'application « ${appCode} » : elle nous renvoie ici au ` +
            `lieu d'ouvrir la session. Son URL de retour n'aboutit pas — l'anomalie est dans le ` +
            `déploiement de l'application, pas dans vos droits.`,
        ),
      );
      return;
    }

    ssoApi
      .authorize({ app_code: appCode, redirect_uri: redirectUri, state: state ?? undefined })
      .then(({ redirect_url, app_name }) => {
        setAppName(app_name);
        // Errors surface on THIS page; only a validated URL is ever navigated to.
        window.location.replace(redirect_url);
      })
      .catch((err) => setError(err));
  }, [isLoading, isAuthenticated, needsProfile, paramsValid, appCode, redirectUri, state, navigate]);

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Connexion SSO</h1>
        {!paramsValid ? (
          <ErrorBanner
            error={new Error("Lien de connexion invalide : paramètres app ou redirect_uri manquants.")}
          />
        ) : (
          <ErrorBanner error={error} />
        )}
        {paramsValid && !error ? (
          <Loading label={appName ? `Redirection vers ${appName}…` : "Vérification…"} />
        ) : (
          <Button
            style={{ width: "100%" }}
            onClick={() => {
              // Repartir d'une série vide : réessayer le lien juste après ne doit pas être
              // bloqué par les passages qui viennent d'échouer.
              clearAuthorizeAttempts();
              navigate("/", { replace: true });
            }}
          >
            Retour à ETIC Members
          </Button>
        )}
      </div>

      {needsProfile ? (
        <ProfileCompletionDialog onContinue={() => setProfilePromptClosed(true)} />
      ) : null}
    </div>
  );
}
