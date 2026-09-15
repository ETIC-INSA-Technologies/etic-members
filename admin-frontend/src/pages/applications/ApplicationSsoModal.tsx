import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import type { Application } from "../../types/api";

export interface ApplicationSsoValues {
  sso_enabled: boolean;
  redirect_uris: string[];
}

interface ApplicationSsoModalProps {
  application: Application;
  busy: boolean;
  error: unknown;
  onSubmit: (values: ApplicationSsoValues) => void;
  onClose: () => void;
}

/** La connexion des membres à une application via ETIC Members, et ses URLs de retour. */
export function ApplicationSsoModal({
  application,
  busy,
  error,
  onSubmit,
  onClose,
}: ApplicationSsoModalProps) {
  const [ssoEnabled, setSsoEnabled] = useState(application.sso_enabled);
  const [redirectUris, setRedirectUris] = useState(application.redirect_uris.join("\n"));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      sso_enabled: ssoEnabled,
      redirect_uris: redirectUris
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    });
  }

  return (
    <FormModal
      title="Connexion SSO"
      formId="app-sso-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <div className="field">
        <label className="checkbox-row" htmlFor="sso_enabled">
          <input
            id="sso_enabled"
            type="checkbox"
            checked={ssoEnabled}
            onChange={(e) => setSsoEnabled(e.target.checked)}
          />
          <span>Autoriser la connexion des membres via ETIC Members (SSO)</span>
        </label>
      </div>
      {ssoEnabled ? (
        <Field
          label="URLs de retour SSO (une par ligne)"
          htmlFor="redirect_uris"
          help="Comparaison exacte : l'application doit présenter exactement l'une de ces URLs (https obligatoire hors localhost, sans query ni fragment)."
        >
          <textarea
            id="redirect_uris"
            rows={3}
            spellCheck={false}
            autoComplete="off"
            value={redirectUris}
            onChange={(e) => setRedirectUris(e.target.value)}
            placeholder={"https://app.etic-insa.com/auth/callback"}
          />
        </Field>
      ) : null}
      {ssoEnabled && redirectUris.trim() === "" ? (
        <div className="alert alert-warning" role="status">
          Sans URL de retour, toute connexion SSO sera refusée.
        </div>
      ) : null}
    </FormModal>
  );
}
