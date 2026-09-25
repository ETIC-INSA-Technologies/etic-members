import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { mandateApi } from "../../api/mandate";
import { Badge } from "../../components/Badge";
import { BoardBadge } from "../../components/StatusBadge";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { PlusIcon } from "../../components/Icons";
import { PermissionGate } from "../../components/PermissionGate";
import { SectionCard } from "../../components/SectionCard";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBanner } from "../../components/ErrorBanner";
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
  const [deleting, setDeleting] = useState<Mandate | null>(null);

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
    mutationFn: () => mandateApi.deleteMandate(deleting!.id),
    onSuccess: () => {
      setDeleting(null);
      invalidate();
    },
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
      title="Historique des mandats"
      actions={
        <PermissionGate permission="eticmembers.org.manage">
          <Button className="btn-icon" size="sm" onClick={() => setShowCreate(true)}>
            <PlusIcon />
            Ajouter un mandat
          </Button>
        </PermissionGate>
      }
    >
      {mandates.length === 0 ? (
        <p className="text-muted">Aucun mandat enregistré.</p>
      ) : (
        <div className="mandate-timeline">
          {years.map((year) => {
            const isCurrent = year === currentYear;
            return (
              <div key={year} className={`mandate-group${isCurrent ? " current" : ""}`}>
                <div className="mandate-group-header">
                  {year}
                  <Badge variant={isCurrent ? "primary" : "neutral"}>
                    {isCurrent ? "Année en cours" : "Mandat passé"}
                  </Badge>
                </div>
                {byMandateYear.get(year)!.map((mandate) => (
                  <div className="mandate-role" key={mandate.id}>
                    <span className="inline-flex">
                      <strong>{mandate.position}</strong>
                      {mandate.is_board ? <BoardBadge isBoard /> : null}
                    </span>
                    <PermissionGate permission="eticmembers.org.manage">
                      <span className="row-actions">
                        <Button size="sm" onClick={() => setEditing(mandate)}>
                          Modifier
                        </Button>
                        <DeleteButton label="ce mandat" onClick={() => setDeleting(mandate)} />
                      </span>
                    </PermissionGate>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {showCreate ? (
        <MandateFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          lockedMemberId={memberId}
          lockedMemberLabel={memberLabel}
          unavailableYears={takenYears}
          onClose={() => {
            setShowCreate(false);
            createMutation.reset();
          }}
          onSubmit={(values) => createMutation.mutate(values)}
        />
      ) : null}

      {editing ? (
        <MandateFormModal
          mode="edit"
          busy={updateMutation.isPending}
          error={updateMutation.error}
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
          onSubmit={(values) => updateMutation.mutate(values)}
        />
      ) : null}

      {deleting ? (
        <ConfirmDialog
          title="Supprimer le mandat"
          message={`Supprimer le mandat « ${deleting.position} » pour ${deleting.mandate_year} ?`}
          confirmLabel="Supprimer"
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => {
            setDeleting(null);
            deleteMutation.reset();
          }}
        />
      ) : null}

      {createMutation.isError && !showCreate ? <ErrorBanner error={createMutation.error} /> : null}
    </SectionCard>
  );
}
