import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { toSnakeCode } from "../../utils/slug";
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
    <FormModal
      title={mode === "create" ? "Créer un groupe" : "Modifier le groupe"}
      formId="group-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <div className="field-row">
        <Field
          label="Code"
          htmlFor="code"
          required
          help="Snake case, non modifiable après création."
        >
          <input
            id="code"
            value={code}
            onChange={(e) => setCode(toSnakeCode(e.target.value))}
            disabled={mode === "edit"}
            required
            pattern="[a-z0-9_]+"
          />
        </Field>
        <Field label="Nom affiché" htmlFor="name" required>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
      </div>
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
