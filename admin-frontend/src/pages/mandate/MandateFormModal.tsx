import { useState } from "react";
import type { FormEvent } from "react";
import { Modal } from "../../components/Modal";
import { ErrorBanner } from "../../components/ErrorBanner";
import { RequiredMark } from "../../components/RequiredMark";
import { useMembers } from "../../hooks/useMembers";
import { usePoles } from "../../hooks/usePoles";
import { getCurrentSchoolYear, isValidSchoolYear } from "../../utils/schoolYear";
import type { MandateCreateRequest } from "../../types/api";

interface MandateFormModalProps {
  busy: boolean;
  error: unknown;
  onSubmit: (values: MandateCreateRequest) => void;
  onClose: () => void;
}

const MANDATE_TYPES = [
  { value: "president", label: "Président" },
  { value: "board_member", label: "Membre du conseil d'administration" },
  { value: "member", label: "Autre rôle / pôle" },
];

export function MandateFormModal({ busy, error, onSubmit, onClose }: MandateFormModalProps) {
  const membersQuery = useMembers({ status: "active", limit: 200, offset: 0 });
  const polesQuery = usePoles();

  const [memberId, setMemberId] = useState("");
  const [type, setType] = useState("board_member");
  const [title, setTitle] = useState("");
  const [pole, setPole] = useState("");
  const [schoolYear, setSchoolYear] = useState(getCurrentSchoolYear());

  const schoolYearValid = isValidSchoolYear(schoolYear);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ member_id: memberId, type, title, pole, school_year: schoolYear });
  }

  return (
    <Modal
      title="Créer un mandat"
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
            disabled={busy || !memberId || !title || !pole || !schoolYearValid}
          >
            {busy ? "Enregistrement…" : "Créer"}
          </button>
        </>
      }
    >
      <form id="mandate-form" onSubmit={handleSubmit}>
        <ErrorBanner error={error} />
        <div className="field">
          <label htmlFor="member">Membre<RequiredMark /></label>
          <select id="member" value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
            <option value="">Sélectionner…</option>
            {membersQuery.data?.items.map((m) => (
              <option key={m.id} value={m.id}>
                {m.first_name} {m.last_name} ({m.email})
              </option>
            ))}
          </select>
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="type">Type de mandat</label>
            <select id="type" value={type} onChange={(e) => setType(e.target.value)}>
              {MANDATE_TYPES.map((t) => (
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
            <label htmlFor="title">Rôle<RequiredMark /></label>
            <input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Président, chargé commercial…"
              required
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
