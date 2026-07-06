import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { startGoogleLogin } from "../auth/googleAuth";
import { buildMockToken } from "../auth/mockToken";
import { AUTH_MODE, GOOGLE_CLIENT_ID } from "../config";
import { ErrorBanner } from "../components/ErrorBanner";
import { RequiredMark } from "../components/RequiredMark";

export function LoginPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showMockForm, setShowMockForm] = useState(AUTH_MODE === "mock" || !GOOGLE_CLIENT_ID);

  const [sub, setSub] = useState("dev-admin-1");
  const [email, setEmail] = useState("admin@etic-insa.com");
  const [firstName, setFirstName] = useState("Admin");
  const [lastName, setLastName] = useState("Dev");

  async function handleGoogleLogin() {
    setError(null);
    setBusy(true);
    try {
      await startGoogleLogin();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  async function handleMockLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const token = buildMockToken({
        sub,
        email,
        given_name: firstName,
        family_name: lastName,
        name: `${firstName} ${lastName}`,
      });
      await loginWithToken(token);
      navigate("/members", { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <h1>ETIC Members</h1>
        <p className="subtitle">Interface d'administration</p>

        <ErrorBanner error={error} />

        <button type="button" className="google-btn" onClick={handleGoogleLogin} disabled={busy}>
          <GoogleIcon />
          Se connecter avec Google
        </button>

        <div className="divider">ou, en développement</div>

        {!showMockForm ? (
          <button
            type="button"
            className="btn"
            style={{ width: "100%" }}
            onClick={() => setShowMockForm(true)}
          >
            Connexion de développement (mock)
          </button>
        ) : (
          <form onSubmit={handleMockLogin}>
            <div className="field">
              <label htmlFor="sub">Google sub (identifiant simulé)<RequiredMark /></label>
              <input id="sub" value={sub} onChange={(e) => setSub(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="email">E-mail<RequiredMark /></label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="first_name">Prénom</label>
                <input
                  id="first_name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="last_name">Nom</label>
                <input
                  id="last_name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                />
              </div>
            </div>
            <button type="submit" className="btn btn-primary" style={{ width: "100%" }} disabled={busy}>
              {busy ? "Connexion…" : "Se connecter (mock)"}
            </button>
            <p className="help-text">
              Nécessite un backend démarré avec <code>AUTH_MODE=mock</code>. Le jeton envoyé
              contient <code>sub</code> et <code>email</code> ; le membre correspondant doit déjà
              exister côté backend (auto-enrôlement désactivé par défaut).
            </p>
          </form>
        )}
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3c-1.6 4.6-6 8-11.3 8-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.1 8 3l6-6C33.6 5.1 29 3 24 3 12.4 3 3 12.4 3 24s9.4 21 21 21 21-9.4 21-21c0-1.4-.1-2.5-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.6 15.9 18.9 13 24 13c3.1 0 5.8 1.1 8 3l6-6C33.6 5.1 29 3 24 3c-7.7 0-14.4 4.4-17.7 10.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 45c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 36.3 26.7 37 24 37c-5.3 0-9.7-3.4-11.3-8.1l-6.5 5C9.5 40.4 16.2 45 24 45z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.1-4.1 5.5l6.2 5.2C40.9 36 44 30.6 44 24c0-1.4-.1-2.5-.4-3.5z"
      />
    </svg>
  );
}
