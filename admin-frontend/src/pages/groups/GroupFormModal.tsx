import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import type { Group } from "../../types/api";

interface GroupFormValues {
  code: string;
  name: string;
  description: string;
}

interface GroupFormModalProps {
  mode: "create" | "edit";
  initial?: Group;
  busy: boolean;
  error: unknown;
  onSubmit: (values: GroupFormValues) => void;
  onClose: () => void;
}

export function GroupFormModal({ mode, initial, busy, error, onSubmit, onClose }: GroupFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ code, name, description });
  }

  return (
    <Modal
      title={mode === "create" ? "Créer un groupe" : "Modifier le groupe"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="submit" form="group-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </>
      }
    >
      <form id="group-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        <div className="field">
          <label htmlFor="code">Code<RequiredMark /></label>
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value.trim().toLowerCase().replace(/\s+/g, "_"))}
            disabled={mode === "edit"}
            required
            pattern="[a-z0-9_]+"
          />
          <p className="help-text">snake_case, stable, non modifiable après création.</p>
        </div>
        <div className="field">
          <label htmlFor="name">Nom affiché<RequiredMark /></label>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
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
