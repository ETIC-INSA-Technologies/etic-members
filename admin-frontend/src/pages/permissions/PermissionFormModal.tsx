import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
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
    <FormModal
      title={mode === "create" ? "Créer une permission" : "Modifier la permission"}
      formId="permission-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <Field
        label="Code"
        htmlFor="code"
        required
        help="Convention : app.ressource.action — le préfixe est le nom de code de l'application (ex. eticmembers.members.read)."
      >
        <input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value.trim().toLowerCase())}
          disabled={mode === "edit"}
          required
          placeholder="app.ressource.action"
          pattern="[a-z0-9_]+(\.[a-z0-9_]+)+"
        />
      </Field>
      <Field label="Nom affiché" htmlFor="name" required>
        <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
      </Field>
      <Field label="Description" htmlFor="description">
        <textarea
          id="description"
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}
