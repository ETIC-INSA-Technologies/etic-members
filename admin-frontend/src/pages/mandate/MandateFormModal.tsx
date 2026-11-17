import { useMemo, useState } from "react";
import {
  FormDialog,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@etic-insa/ui";
import { MemberSearchSelect } from "../../components/MemberSearchSelect";
import { PositionSearchSelect } from "../../components/PositionSearchSelect";
import { usePoles } from "../../hooks/usePoles";
import { usePositions } from "../../hooks/usePositions";
import { useMandateYears } from "../../hooks/useMandate";
import { getCurrentMandateYear, isValidMandateYear } from "../../utils/mandateYear";
import type { Member } from "../../types/api";

export interface MandateFormValues {
  member_id: string;
  position_id: string;
  mandate_year: string;
}

interface MandateFormModalProps {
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
  /**
   * Envoi (`mutateAsync`) : le dialogue attend la promesse, se ferme si elle aboutit et
   * affiche l'erreur si elle échoue.
   */
  onSubmit: (values: MandateFormValues) => Promise<unknown>;
  /** Fermeture, après un envoi réussi comme sur « Annuler ». */
  onClose: () => void;
}

export function MandateFormModal({
  mode = "create",
  lockedMemberId,
  lockedMemberLabel,
  unavailableYears,
  initial,
  onSubmit,
  onClose,
}: MandateFormModalProps) {
  const polesQuery = usePoles();
  const positionsQuery = usePositions();
  // Current mandate year computed server-side from the mandate changeover date
  // (usually already cached by the mandate page); local computation as fallback.
  const mandateYearsQuery = useMandateYears();

  // Editing always locks the member, so the picker is only ever used to choose a new one.
  const [member, setMember] = useState<Member | null>(null);
  const memberId = lockedMemberId ?? member?.id ?? "";
  const [positionId, setPositionId] = useState(initial?.position_id ?? "");
  // L'année d'origine est figée à l'ouverture : l'année courante, qui peut arriver du serveur
  // après coup, ne doit pas faire passer un formulaire intact pour modifié.
  const [initialYear] = useState(
    () => initial?.mandate_year ?? mandateYearsQuery.data?.current ?? getCurrentMandateYear(),
  );
  const [mandateYear, setMandateYear] = useState(initialYear);
  const modifie =
    member !== null || positionId !== (initial?.position_id ?? "") || mandateYear !== initialYear;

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

  return (
    <FormDialog
      modifie={modifie}
      titre={mode === "edit" ? "Modifier le mandat" : "Créer un mandat"}
      // Monté par la page le temps de l'édition : la fermeture la prévient.
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      libelleEnvoyer={mode === "edit" ? "Enregistrer" : "Créer"}
      envoiDesactive={!memberId || !positionId || !mandateYearValid}
      onEnvoyer={() =>
        onSubmit({ member_id: memberId, position_id: positionId, mandate_year: selectedYear })
      }
    >
      <FormField
        libelle="Membre"
        id="member"
        obligatoire
        description={memberFixed ? undefined : "Recherche par nom, prénom ou e-mail."}
      >
        {memberFixed ? (
          <Input value={lockedMemberLabel ?? ""} disabled className="truncate" />
        ) : (
          <MemberSearchSelect value={member} onChange={setMember} />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField libelle="Poste" id="position" obligatoire>
          <PositionSearchSelect value={positionId} onChange={setPositionId} />
        </FormField>
        <FormField
          libelle="Année de mandat"
          id="mandate_year"
          obligatoire
          description={
            noYearAvailable
              ? "Ce membre occupe déjà un poste sur chaque année disponible."
              : undefined
          }
        >
          <Select
            items={mandateYearOptions.map((year) => ({ value: year, label: year }))}
            value={selectedYear || null}
            onValueChange={(year) => {
              if (year) setMandateYear(year);
            }}
            required
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Sélectionner…" />
            </SelectTrigger>
            <SelectContent>
              {mandateYearOptions.map((year) => (
                <SelectItem key={year} value={year}>
                  {year}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      </div>
      <FormField libelle="Pôle" id="pole" description="Déterminé par le poste sélectionné.">
        <Input value={poleLabel} placeholder="Sélectionnez un poste…" disabled readOnly />
      </FormField>
    </FormDialog>
  );
}
