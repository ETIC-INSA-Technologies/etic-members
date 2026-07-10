import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { useMembers } from "../../hooks/useMembers";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { useMandateYears } from "../../hooks/useMandate";
import { getCurrentMandateYear, isValidMandateYear } from "../../utils/mandateYear";

export interface MandateFormValues {
  member_id: string;
  position_id: string;
  mandate_year: string;
}

interface MandateFormModalProps {
  busy: boolean;
  error: unknown;
  mode?: "create" | "edit";
  /** When set, the member is fixed (e.g. adding a mandate from a member page). */
  lockedMemberId?: string;
  lockedMemberLabel?: string;
  /**
   * Mandate years the locked member already serves: a member holds one position per year,
   * so these are dropped from the dropdown rather than offered and refused with a 409.
   */
  unavailableYears?: string[];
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
  unavailableYears,
  initial,
  onSubmit,
  onClose,
}: MandateFormModalProps) {
  const membersQuery = useMembers({ status: "active", limit: 200, offset: 0 });
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  // Current mandate year computed server-side from the mandate changeover date
  // (usually already cached by the mandate page); local computation as fallback.
  const mandateYearsQuery = useMandateYears();

  const [memberId, setMemberId] = useState(lockedMemberId ?? initial?.member_id ?? "");
  const [positionId, setPositionId] = useState(initial?.position_id ?? "");
  const [mandateYear, setMandateYear] = useState(
    initial?.mandate_year ?? mandateYearsQuery.data?.current ?? getCurrentMandateYear(),
  );

  const memberFixed = !!lockedMemberId;

  // The pole is carried by the position, not chosen on the mandate: show the selected
  // position's pole read-only so the user still sees which pole they are assigning to.
  const selectedPosition = positionsQuery.data?.items.find((p) => p.id === positionId);
  const poleLabel = selectedPosition
    ? (polesQuery.data?.items.find((p) => p.code === selectedPosition.pole)?.name ??
      selectedPosition.pole)
    : "";

  // Options come from the server (start year → current year, next year a month early), minus
  // the years the member already serves. Always keep the selected value present, even when
  // editing a historical mandate whose year falls outside the generated range.
  const mandateYearOptions = useMemo(() => {
    const taken = new Set(unavailableYears ?? []);
    const options = (mandateYearsQuery.data?.selectable ?? []).filter((y) => !taken.has(y));
    if (mandateYear && !taken.has(mandateYear) && !options.includes(mandateYear)) {
      return [mandateYear, ...options];
    }
    return options;
  }, [mandateYearsQuery.data?.selectable, mandateYear, unavailableYears]);

  // The default year (or the one left over from a previous pick) may be one of the member's
  // taken years: fall back to the first year still open to them.
  const selectedYear = mandateYearOptions.includes(mandateYear)
    ? mandateYear
    : (mandateYearOptions[0] ?? "");
  const mandateYearValid = isValidMandateYear(selectedYear);
  const noYearAvailable = !mandateYearsQuery.isLoading && mandateYearOptions.length === 0;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit({ member_id: memberId, position_id: positionId, mandate_year: selectedYear });
  }

  return (
    <FormModal
      title={mode === "edit" ? "Modifier le mandat" : "Créer un mandat"}
      formId="mandate-form"
      busy={busy}
      error={error}
      submitLabel={mode === "edit" ? "Enregistrer" : "Créer"}
      submitDisabled={!memberId || !positionId || !mandateYearValid}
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
        <Field label="Poste" htmlFor="position" required>
          <select
            id="position"
            value={positionId}
            onChange={(e) => setPositionId(e.target.value)}
            required
          >
            <option value="">Sélectionner…</option>
            {positionsQuery.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="Année de mandat"
          htmlFor="mandate_year"
          required
          help={
            noYearAvailable
              ? "Ce membre occupe déjà un poste sur chaque année disponible."
              : undefined
          }
        >
          <select
            id="mandate_year"
            value={selectedYear}
            onChange={(e) => setMandateYear(e.target.value)}
            required
          >
            {mandateYearOptions.length === 0 ? (
              <option value="">Sélectionner…</option>
            ) : null}
            {mandateYearOptions.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Pôle" htmlFor="pole" help="Déterminé par le poste sélectionné.">
        <input
          id="pole"
          value={poleLabel}
          placeholder="Sélectionnez un poste…"
          disabled
          readOnly
        />
      </Field>
    </FormModal>
  );
}
