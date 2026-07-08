import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";

export interface PoleFormValues {
  name: string;
}

interface PoleFormModalProps {
  busy: boolean;
  error: unknown;
  mode: "create" | "edit";
  initial?: Partial<PoleFormValues>;
  onSubmit: (values: PoleFormValues) => void;
  onClose: () => void;
}

export function PoleFormModal({
  busy,
  error,
  mode,
  initial,
  onSubmit,
  onClose,
}: PoleFormModalProps) {
  const [name, setName] = useState(initial?.name ?? "");

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ name: name.trim() });
  }

  return (
    <FormModal
      title={mode === "edit" ? "Modifier le pôle" : "Créer un pôle"}
      formId="pole-form"
      size="sm"
      busy={busy}
      error={error}
      submitLabel={mode === "edit" ? "Enregistrer" : "Créer"}
      submitDisabled={!name.trim()}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <Field
        label="Nom du pôle"
        htmlFor="pole-name"
        required
        help={mode === "create" ? "Le code interne est dérivé automatiquement du nom." : undefined}
      >
        <input
          id="pole-name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex. Marketing"
          required
        />
      </Field>
    </FormModal>
  );
}
