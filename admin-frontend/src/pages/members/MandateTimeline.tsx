import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { mandateApi } from "../../api/mandate";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { PermissionGate } from "../../components/PermissionGate";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBanner } from "../../components/ErrorBanner";
import { MandateFormModal } from "../mandate/MandateFormModal";
import type { MandateFormValues } from "../mandate/MandateFormModal";
import { useSchoolYears } from "../../hooks/useMandate";
import { compareSchoolYearsDesc, getCurrentMandateYear } from "../../utils/schoolYear";
import { mandateTypeLabel } from "../../types/api";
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
    queryClient.invalidateQueries({ queryKey: ["mandate-school-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: memberId,
        type: values.type,
        title: values.title || undefined,
        pole: values.pole,
        school_year: values.school_year,
      }),
    onSuccess: () => {
      setShowCreate(false);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.updateMandate(editing!.id, {
        type: values.type,
        title: values.title || undefined,
        pole: values.pole,
        school_year: values.school_year,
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
  const currentYear = useSchoolYears().data?.current ?? getCurrentMandateYear();
  const bySchoolYear = new Map<string, Mandate[]>();
  for (const mandate of mandates) {
    const list = bySchoolYear.get(mandate.school_year) ?? [];
    list.push(mandate);
    bySchoolYear.set(mandate.school_year, list);
  }
  const years = Array.from(bySchoolYear.keys()).sort(compareSchoolYearsDesc);

  return (
    <div>
      <PermissionGate permission="eticmembers.board.manage">
        <div style={{ marginBottom: 12 }}>
          <Button size="sm" onClick={() => setShowCreate(true)}>
            + Ajouter un mandat
          </Button>
        </div>
      </PermissionGate>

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
                {bySchoolYear.get(year)!.map((mandate) => (
                  <div className="mandate-role" key={mandate.id}>
                    <span>
                      <strong>{mandateTypeLabel(mandate.type)}</strong>
                      {mandate.role && mandate.role !== mandateTypeLabel(mandate.type)
                        ? ` — ${mandate.role}`
                        : ""}
                    </span>
                    <span>{mandate.pole}</span>
                    <PermissionGate permission="eticmembers.board.manage">
                      <span className="row-actions">
                        <Button size="sm" onClick={() => setEditing(mandate)}>
                          Modifier
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => setDeleting(mandate)}>
                          Supprimer
                        </Button>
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
          initial={{
            member_id: memberId,
            type: editing.type,
            title: editing.role,
            pole: editing.pole,
            school_year: editing.school_year,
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
          message={`Supprimer le mandat « ${mandateTypeLabel(deleting.type)} » pour ${deleting.school_year} ?`}
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => setDeleting(null)}
        />
      ) : null}

      {createMutation.isError && !showCreate ? <ErrorBanner error={createMutation.error} /> : null}
    </div>
  );
}
