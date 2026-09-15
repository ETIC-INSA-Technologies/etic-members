import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { toSnakeCode } from "../../utils/slug";
import type { Application } from "../../types/api";

export interface ApplicationFormValues {
  code: string;
  name: string;
  description: string;
  base_url: string;
}

interface ApplicationFormModalProps {
  mode: "create" | "edit";
  initial?: Application;
  busy: boolean;
  error: unknown;
  onSubmit: (values: ApplicationFormValues) => void;
  onClose: () => void;
}

/**
 * L'identité d'une application. Sa connexion SSO et ses droits se règlent depuis sa fiche
 * (`ApplicationDetailPage`), une fois l'application déclarée.
 */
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

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ code, name, description, base_url: baseUrl });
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
            spellCheck={false}
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={mode === "edit"}
            required
          />
        </Field>
        <Field label="Nom affiché" htmlFor="name" required>
          <input
            id="name"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </Field>
      </div>
      <Field label="URL principale" htmlFor="base_url">
        <input
          id="base_url"
          type="url"
          spellCheck={false}
          autoComplete="off"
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
      {mode === "create" ? (
        <p className="help-text">
          Une fois l'application déclarée, configurez sa connexion SSO et ses droits depuis sa
          fiche.
        </p>
      ) : null}
    </FormModal>
  );
}
