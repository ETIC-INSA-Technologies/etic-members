import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import type { Permission } from "../../types/api";

interface PermissionFormValues {
  code: string;
  name: string;
  description: string;
}

interface PermissionFormModalProps {
  mode: "create" | "edit";
  initial?: Permission;
  busy: boolean;
  error: unknown;
  onSubmit: (values: PermissionFormValues) => void;
  onClose: () => void;
}

export function PermissionFormModal({
  mode,
  initial,
  busy,
  error,
  onSubmit,
  onClose,
}: PermissionFormModalProps) {
  const [code, setCode] = useState(initial?.code ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ code, name, description });
  }

  return (
    <Modal
      title={mode === "create" ? "Créer une permission" : "Modifier la permission"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button type="submit" form="permission-form" className="btn btn-primary" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </button>
        </>
      }
    >
      <form id="permission-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        <div className="field">
          <label htmlFor="code">Code<RequiredMark /></label>
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value.trim().toLowerCase())}
            disabled={mode === "edit"}
            required
            placeholder="ressource.action"
            pattern="[a-z0-9_]+\.[a-z0-9_]+"
          />
          <p className="help-text">Convention : ressource.action (ex. members.read).</p>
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
