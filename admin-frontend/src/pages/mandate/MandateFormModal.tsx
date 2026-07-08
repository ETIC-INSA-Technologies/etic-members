import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { useMembers } from "../../hooks/useMembers";
import { usePoles } from "../../hooks/usePoles";
import { useSchoolYears } from "../../hooks/useMandate";
import { getCurrentMandateYear, isValidSchoolYear } from "../../utils/schoolYear";
import { MANDATE_TYPE_OPTIONS } from "../../types/api";
import type { MandateType } from "../../types/api";

export interface MandateFormValues {
  member_id: string;
  type: MandateType;
  title: string;
  pole: string;
  school_year: string;
}

interface MandateFormModalProps {
  busy: boolean;
  error: unknown;
  mode?: "create" | "edit";
  /** When set, the member is fixed (e.g. adding a mandate from a member page). */
  lockedMemberId?: string;
  lockedMemberLabel?: string;
  initial?: Partial<MandateFormValues>;
  onSubmit: (values: MandateFormValues) => void;
  onClose: () => void;
}

export function MandateFormModal({
  busy,
  error,
  mode = "create",
  lockedMemberId,
  lockedMemberLabel,
  initial,
  onSubmit,
  onClose,
}: MandateFormModalProps) {
  const membersQuery = useMembers({ status: "active", limit: 200, offset: 0 });
  const polesQuery = usePoles();
  // Current mandate year computed server-side from the mandate changeover date
  // (usually already cached by the mandate page); local computation as fallback.
  const schoolYearsQuery = useSchoolYears();

  const [memberId, setMemberId] = useState(lockedMemberId ?? initial?.member_id ?? "");
  const [type, setType] = useState<MandateType>(initial?.type ?? "member");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [pole, setPole] = useState(initial?.pole ?? "");
  const [schoolYear, setSchoolYear] = useState(
    initial?.school_year ?? schoolYearsQuery.data?.current ?? getCurrentMandateYear(),
  );

  const schoolYearValid = isValidSchoolYear(schoolYear);
  const memberFixed = !!lockedMemberId;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ member_id: memberId, type, title, pole, school_year: schoolYear });
  }

  return (
    <FormModal
      title={mode === "edit" ? "Modifier le mandat" : "Créer un mandat"}
      formId="mandate-form"
      busy={busy}
      error={error}
      submitLabel={mode === "edit" ? "Enregistrer" : "Créer"}
      submitDisabled={!memberId || !pole || !schoolYearValid}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <Field label="Membre" htmlFor="member" required>
        {memberFixed ? (
          <input id="member" value={lockedMemberLabel ?? ""} disabled />
        ) : (
          <select
            id="member"
            value={memberId}
            onChange={(e) => setMemberId(e.target.value)}
            required
          >
            <option value="">Sélectionner…</option>
            {membersQuery.data?.items.map((m) => (
              <option key={m.id} value={m.id}>
                {m.first_name} {m.last_name} ({m.email})
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="field-row">
        <Field label="Type de mandat" htmlFor="type" required>
          <select
            id="type"
            value={type}
            onChange={(e) => setType(e.target.value as MandateType)}
            required
          >
            {MANDATE_TYPE_OPTIONS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Année scolaire"
          htmlFor="school_year"
          required
          help={!schoolYearValid ? "Format attendu : YYYY-YYYY." : undefined}
        >
          <input
            id="school_year"
            value={schoolYear}
            onChange={(e) => setSchoolYear(e.target.value)}
            placeholder="2026-2027"
            required
          />
        </Field>
      </div>
      <div className="field-row">
        <Field label="Libellé (optionnel)" htmlFor="title">
          <input
            id="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Laisser vide pour utiliser le type"
          />
        </Field>
        <Field label="Pôle" htmlFor="pole" required>
          <select id="pole" value={pole} onChange={(e) => setPole(e.target.value)} required>
            <option value="">Sélectionner…</option>
            {polesQuery.data?.items.map((p) => (
              <option key={p.id} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </FormModal>
  );
}
