import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import type { Application } from "../../types/api";

interface ApplicationFormValues {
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
    <Modal
      title={mode === "create" ? "Déclarer une application" : "Modifier l'application"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="submit" form="app-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </>
      }
    >
      <form id="app-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        <div className="field">
          <label htmlFor="code">Code<RequiredMark /></label>
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value.trim().toLowerCase().replace(/\s+/g, "_"))}
            disabled={mode === "edit"}
            required
          />
        </div>
        <div className="field">
          <label htmlFor="name">Nom affiché<RequiredMark /></label>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="base_url">URL principale</label>
          <input
            id="base_url"
            type="url"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://app.etic-insa.com"
          />
        </div>
        <div className="field">
          <label htmlFor="description">Description</label>
          <textarea
            id="description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </form>
    </Modal>
  );
}
