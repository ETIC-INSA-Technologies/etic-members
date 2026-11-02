import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, DeleteButton, ErrorBanner, SectionCard } from "@etic-insa/ui";
import { PlusIcon } from "lucide-react";
import { mandateApi } from "../../api/mandate";
import { BoardBadge } from "../../components/MemberBadges";
import { PermissionGate } from "../../components/PermissionGate";
import { MandateFormModal } from "../mandate/MandateFormModal";
import type { MandateFormValues } from "../mandate/MandateFormModal";
import { useMandateYears } from "../../hooks/useMandate";
import { compareMandateYearsDesc, getCurrentMandateYear } from "../../utils/mandateYear";
import type { Mandate } from "../../types/api";

interface MandateTimelineProps {
  memberId: string;
  memberLabel: string;
  mandates: Mandate[];
}

/**
 * Renders a member's mandate history grouped by school year (newest first) and
 * lets an authorised user add, edit and remove mandates (cahier §12.2).
 */
export function MandateTimeline({ memberId, memberLabel, mandates }: MandateTimelineProps) {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Mandate | null>(null);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["member", memberId] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
    queryClient.invalidateQueries({ queryKey: ["current-officers"] });
    queryClient.invalidateQueries({ queryKey: ["mandate-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: memberId,
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.updateMandate(editing!.id, {
        position_id: values.position_id,
        mandate_year: values.mandate_year,
      }),
    onSuccess: () => {
      setEditing(null);
      invalidate();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (mandate: Mandate) => mandateApi.deleteMandate(mandate.id),
    onSuccess: invalidate,
  });

  // "Current" badge follows the server-computed mandate year (changeover-based);
  // falls back to the local default if the caller lacks board.read.
  const currentYear = useMandateYears().data?.current ?? getCurrentMandateYear();
  const byMandateYear = new Map<string, Mandate[]>();
  for (const mandate of mandates) {
    const list = byMandateYear.get(mandate.mandate_year) ?? [];
    list.push(mandate);
    byMandateYear.set(mandate.mandate_year, list);
  }
  const years = Array.from(byMandateYear.keys()).sort(compareMandateYearsDesc);
  // One position per member and per year: a year already served is not offered again. When
  // editing, the mandate's own year stays available — it is the one being moved.
  const takenYears = mandates.map((m) => m.mandate_year);

  return (
    // La frise porte sa carte : « Ajouter un mandat » se range alors dans l'en-tête, comme
    // l'action des autres sections, au lieu de flotter au-dessus de la liste.
    <SectionCard
      titre="Historique des mandats"
      actions={
        <PermissionGate permission="eticmembers.org.manage">
          <Button variant="outline" size="sm" onClick={() => setShowCreate(true)}>
            <PlusIcon data-icon="inline-start" />
            Ajouter un mandat
          </Button>
        </PermissionGate>
      }
    >
      {mandates.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun mandat enregistré.</p>
      ) : (
        // Une liste, pas une pile d'encadrés : un filet entre deux années suffit à les séparer,
        // et le badge « Année en cours » à marquer l'année courante.
        <ul className="flex flex-col divide-y" aria-label="Mandats par année">
          {years.map((year) => {
            // A year after the current one — prepared through the handover — is upcoming, not past.
            const order = compareMandateYearsDesc(year, currentYear);
            const badge =
              order === 0
                ? { variant: "default" as const, label: "Année en cours" }
                : order < 0
                  ? { variant: "success" as const, label: "Mandat à venir" }
                  : { variant: "secondary" as const, label: "Mandat passé" };
            return (
              <li key={year} className="flex flex-col gap-2 py-3.5 first:pt-0 last:pb-0">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {year}
                  <Badge variant={badge.variant}>{badge.label}</Badge>
                </div>
                {byMandateYear.get(year)!.map((mandate) => (
                  <div
                    key={mandate.id}
                    className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <strong className="font-medium">{mandate.position}</strong>
                      {mandate.is_board ? <BoardBadge isBoard /> : null}
                    </span>
                    <PermissionGate permission="eticmembers.org.manage">
                      <span className="flex items-center gap-1">
                        <Button variant="outline" size="sm" onClick={() => setEditing(mandate)}>
                          Modifier
                        </Button>
                        <DeleteButton
                          libelle="ce mandat"
                          confirmation={{
                            titre: "Supprimer le mandat",
                            description: `Supprimer le mandat « ${mandate.position} » pour ${mandate.mandate_year} ?`,
                          }}
                          onSupprimer={() => deleteMutation.mutateAsync(mandate)}
                        />
                      </span>
                    </PermissionGate>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      )}

      {showCreate ? (
        <MandateFormModal
          mode="create"
          lockedMemberId={memberId}
          lockedMemberLabel={memberLabel}
          unavailableYears={takenYears}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutateAsync(values)}
        />
      ) : null}

      {editing ? (
        <MandateFormModal
          mode="edit"
          lockedMemberId={memberId}
          lockedMemberLabel={memberLabel}
          unavailableYears={takenYears.filter((y) => y !== editing.mandate_year)}
          initial={{
            member_id: memberId,
            position_id: editing.position_id,
            mandate_year: editing.mandate_year,
          }}
          onClose={() => {
            setEditing(null);
            updateMutation.reset();
          }}
          onSubmit={(values) => updateMutation.mutateAsync(values)}
        />
      ) : null}

      {!showCreate ? <ErrorBanner erreur={createMutation.error} className="mt-3" /> : null}
    </SectionCard>
  );
}
