import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { toSnakeCode } from "../../utils/slug";
import type { Application } from "../../types/api";

interface ApplicationFormValues {
  code: string;
  name: string;
  description: string;
  base_url: string;
  sso_enabled: boolean;
  redirect_uris: string[];
}

interface ApplicationFormModalProps {
  mode: "create" | "edit";
  initial?: Application;
  busy: boolean;
  error: unknown;
  onSubmit: (values: ApplicationFormValues) => void;
  onClose: () => void;
}

export function ApplicationFormModal({
  mode,
  initial,
  busy,
  error,
  onSubmit,
  onClose,
}: ApplicationFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [baseUrl, setBaseUrl] = useState(initial?.base_url ?? "");
  const [ssoEnabled, setSsoEnabled] = useState(initial?.sso_enabled ?? false);
  const [redirectUris, setRedirectUris] = useState((initial?.redirect_uris ?? []).join("\n"));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({
      code,
      name,
      description,
      base_url: baseUrl,
      sso_enabled: ssoEnabled,
      redirect_uris: redirectUris
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    });
  }

  return (
    <FormModal
      title={mode === "create" ? "Déclarer une application" : "Modifier l'application"}
      formId="app-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <div className="field-row">
        <Field label="Code" htmlFor="code" required>
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={mode === "edit"}
            required
          />
        </Field>
        <Field label="Nom affiché" htmlFor="name" required>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
      </div>
      <Field label="URL principale" htmlFor="base_url">
        <input
          id="base_url"
          type="url"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder="https://app.etic-insa.com"
        />
      </Field>
      <Field label="Description" htmlFor="description">
        <textarea
          id="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <label className="checkbox-row" htmlFor="sso_enabled">
        <input
          id="sso_enabled"
          type="checkbox"
          checked={ssoEnabled}
          onChange={(e) => setSsoEnabled(e.target.checked)}
        />
        <span>Autoriser la connexion des membres via ETIC Members (SSO)</span>
      </label>
      {ssoEnabled ? (
        <Field
          label="URLs de retour SSO (une par ligne)"
          htmlFor="redirect_uris"
          help="Comparaison exacte : l'application doit présenter exactement l'une de ces URLs (https obligatoire hors localhost, sans query ni fragment)."
        >
          <textarea
            id="redirect_uris"
            rows={3}
            value={redirectUris}
            onChange={(e) => setRedirectUris(e.target.value)}
            placeholder={"https://app.etic-insa.com/auth/callback"}
          />
        </Field>
      ) : null}
    </FormModal>
  );
}
