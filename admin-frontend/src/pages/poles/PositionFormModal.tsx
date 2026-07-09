import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { useGroups } from "../../hooks/useGroups";
import { usePoles } from "../../hooks/usePoles";
import { MANDATE_TYPE_OPTIONS } from "../../types/api";
import type { MandateType } from "../../types/api";

// Categories whose holder sits on the board — mirrors backend BOARD_CATEGORIES so the UI can
// preview the derived "fait partie du CA" flag before saving.
const BOARD_CATEGORIES = new Set<MandateType>([
  "president",
  "secretary_general",
  "treasurer",
  "board",
]);

export interface PositionFormValues {
  name: string;
  category: MandateType;
  /** Code of the pole this position belongs to (carried by the poste, not the mandate). */
  pole: string;
  description: string;
  groups: string[];
}

interface PositionFormModalProps {
  busy: boolean;
  error: unknown;
  mode: "create" | "edit";
  initial?: Partial<PositionFormValues>;
  onSubmit: (values: PositionFormValues) => void;
  onClose: () => void;
}

export function PositionFormModal({
  busy,
  error,
  mode,
  initial,
  onSubmit,
  onClose,
}: PositionFormModalProps) {
  const groupsQuery = useGroups();
  const polesQuery = usePoles();
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState<MandateType>(initial?.category ?? "other");
  const [pole, setPole] = useState(initial?.pole ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [groups, setGroups] = useState<string[]>(initial?.groups ?? []);

  const isBoard = BOARD_CATEGORIES.has(category);

  function toggleGroup(code: string) {
    setGroups((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ name: name.trim(), category, pole, description: description.trim(), groups });
  }

  return (
    <FormModal
      title={mode === "edit" ? "Modifier le poste" : "Créer un poste"}
      formId="position-form"
      busy={busy}
      error={error}
      submitLabel={mode === "edit" ? "Enregistrer" : "Créer"}
      submitDisabled={!name.trim() || !pole}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <Field label="Nom du poste" htmlFor="pos-name" required>
        <input
          id="pos-name"
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex. Responsable DSI"
          required
        />
      </Field>
      <Field label="Pôle" htmlFor="pos-pole" required help="Le pôle auquel ce poste appartient.">
        <select id="pos-pole" value={pole} onChange={(e) => setPole(e.target.value)} required>
          <option value="">Sélectionner…</option>
          {polesQuery.data?.items.map((p) => (
            <option key={p.id} value={p.code}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="Catégorie"
        htmlFor="pos-category"
        help={
          isBoard
            ? "Ce poste fait partie du conseil d'administration (CA)."
            : "Ce poste ne fait pas partie du CA."
        }
      >
        <select
          id="pos-category"
          value={category}
          onChange={(e) => setCategory(e.target.value as MandateType)}
        >
          {MANDATE_TYPE_OPTIONS.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Groupes de droits obligatoires" htmlFor="pos-groups">
        <div className="position-group-picker">
          {(groupsQuery.data?.items ?? []).map((g) => (
            <label key={g.id} className="checkbox-row">
              <input
                type="checkbox"
                checked={groups.includes(g.code)}
                onChange={() => toggleGroup(g.code)}
              />
              <span>
                {g.name}
                {g.is_system ? (
                  <span className="critique-star" aria-label="critique" title="Groupe critique">
                    {" "}
                    *
                  </span>
                ) : null}
              </span>
            </label>
          ))}
          {(groupsQuery.data?.items ?? []).length === 0 ? (
            <span className="text-muted">Aucun groupe disponible.</span>
          ) : null}
        </div>
        {(groupsQuery.data?.items ?? []).some((g) => g.is_system) ? (
          <p className="help-text">
            <span className="critique-star">*</span> groupe critique
          </p>
        ) : null}
      </Field>
      <Field label="Description (optionnelle)" htmlFor="pos-description">
        <textarea
          id="pos-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
        />
      </Field>
    </FormModal>
  );
}
