import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import { useMembers } from "../../hooks/useMembers";
import { usePoles } from "../../hooks/usePoles";
import { getCurrentSchoolYear, isValidSchoolYear } from "../../utils/schoolYear";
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

  const [memberId, setMemberId] = useState(lockedMemberId ?? initial?.member_id ?? "");
  const [type, setType] = useState<MandateType>(initial?.type ?? "member");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [pole, setPole] = useState(initial?.pole ?? "");
  const [schoolYear, setSchoolYear] = useState(initial?.school_year ?? getCurrentSchoolYear());

  const schoolYearValid = isValidSchoolYear(schoolYear);
  const memberFixed = !!lockedMemberId;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ member_id: memberId, type, title, pole, school_year: schoolYear });
  }

  return (
    <Modal
      title={mode === "edit" ? "Modifier le mandat" : "Créer un mandat"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Annuler
          </button>
          <button
            type="submit"
            form="mandate-form"
            className="btn btn-primary"
            disabled={busy || !memberId || !pole || !schoolYearValid}
          >
            {busy ? "Enregistrement…" : mode === "edit" ? "Enregistrer" : "Créer"}
          </button>
        </>
      }
    >
      <form id="mandate-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        <div className="field">
          <label htmlFor="member">Membre<RequiredMark /></label>
          {memberFixed ? (
            <input id="member" value={lockedMemberLabel ?? ""} disabled />
          ) : (
            <select id="member" value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
              <option value="">Sélectionner…</option>
              {membersQuery.data?.items.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.first_name} {m.last_name} ({m.email})
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="type">Type de mandat<RequiredMark /></label>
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
          </div>
          <div className="field">
            <label htmlFor="school_year">Année scolaire<RequiredMark /></label>
            <input
              id="school_year"
              value={schoolYear}
              onChange={(e) => setSchoolYear(e.target.value)}
              placeholder="2026-2027"
              required
            />
            {!schoolYearValid ? <p className="help-text">Format attendu : YYYY-YYYY.</p> : null}
          </div>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="title">Libellé (optionnel)</label>
            <input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Laisser vide pour utiliser le type"
            />
          </div>
          <div className="field">
            <label htmlFor="pole">Pôle<RequiredMark /></label>
            <select id="pole" value={pole} onChange={(e) => setPole(e.target.value)} required>
              <option value="">Sélectionner…</option>
              {polesQuery.data?.items.map((p) => (
                <option key={p.id} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </form>
    </Modal>
  );
}
