import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { ssoApi } from "../api/sso";
import { ErrorBanner } from "../components/ErrorBanner";
import { Loading } from "../components/Loading";
import { Button } from "../components/Button";
import { buildServerAuthorizeUrl } from "../utils/ssoResume";

/**
 * TRANSITION — legacy SSO entry point `/authorize?app=…&redirect_uri=…&state=…`.
 *
 * The authorization endpoint now lives on the API (`GET /api/v1/auth/sso/authorize`, which
 * reads its own session cookie and needs neither this SPA nor JavaScript). Satellites should
 * point there directly; this page only forwards the ones that still point here, with the
 * same parameters, and will be removed once they have moved.
 *
 * When this browser already holds a session, the cookie is (re)established first so that a
 * session opened before the cookie existed is not bounced through the login page.
 */
export function AuthorizePage() {
  const { isAuthenticated, isLoading } = useAuth();
  const navigate = useNavigate();

  const params = new URLSearchParams(window.location.search);
  const appCode = params.get("app");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state");
  const paramsValid = !!appCode && !!redirectUri;

  useEffect(() => {
    if (isLoading || !paramsValid) return;
    const target = buildServerAuthorizeUrl({ app: appCode, redirect_uri: redirectUri, state });
    const forward = () => window.location.replace(target);
    if (isAuthenticated) {
      // Best effort: the server endpoint handles a missing cookie itself.
      ssoApi.establishSession().then(forward, forward);
    } else {
      forward();
    }
  }, [isLoading, isAuthenticated, paramsValid, appCode, redirectUri, state]);

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>Connexion SSO</h1>
        {!paramsValid ? (
          <>
            <ErrorBanner
              error={new Error("Lien de connexion invalide : paramètres app ou redirect_uri manquants.")}
            />
            <Button style={{ width: "100%" }} onClick={() => navigate("/", { replace: true })}>
              Retour à ETIC Members
            </Button>
          </>
        ) : (
          <Loading label="Redirection…" />
        )}
      </div>
    </div>
  );
}
