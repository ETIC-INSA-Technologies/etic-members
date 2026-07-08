import { useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCurrentOfficers, useMandatesByYear, useMandateYears } from "../../hooks/useMandate";
import { usePoles } from "../../hooks/usePoles";
import { mandateApi } from "../../api/mandate";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { DetailItem } from "../../components/DetailItem";
import { PageHeader } from "../../components/PageHeader";
import { QueryBoundary } from "../../components/QueryBoundary";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { MandateFormModal } from "./MandateFormModal";
import type { MandateFormValues } from "./MandateFormModal";
import { getCurrentMandateYear } from "../../utils/mandateYear";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import type { MandateListItem, Officer } from "../../types/api";

export function MandatePage() {
  return (
    <RequirePermission anyOf={["eticmembers.board.read", "eticmembers.president.read"]}>
      <MandatePageContent />
    </RequirePermission>
  );
}

function OfficerCard({ title, officer }: { title: string; officer: Officer | null }) {
  return (
    <DetailItem label={title}>
      {officer ? (
        <Link to={`/members/${officer.member_id}`}>
          {officer.first_name} {officer.last_name}
        </Link>
      ) : (
        <span className="text-muted">Non défini</span>
      )}
    </DetailItem>
  );
}

function MandatePageContent() {
  const officersQuery = useCurrentOfficers();
  const mandateYearsQuery = useMandateYears();
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("eticmembers.board.manage");

  // Mandates store the pole *code*; show its human label (fall back to the code).
  const poleLabel = (code: string) =>
    polesQuery.data?.items.find((p) => p.code === code)?.name ?? code;

  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<MandateListItem | null>(null);
  const [deleting, setDeleting] = useState<MandateListItem | null>(null);

  // Default the selector to the most recent year with data, else the current mandate
  // year (computed server-side from the mandate changeover date).
  useEffect(() => {
    if (selectedYear !== null) return;
    const data = mandateYearsQuery.data;
    if (!data) return;
    setSelectedYear(data.items[0] ?? data.current ?? getCurrentMandateYear());
  }, [mandateYearsQuery.data, selectedYear]);

  const mandatesQuery = useMandatesByYear(selectedYear);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["current-officers"] });
    queryClient.invalidateQueries({ queryKey: ["mandate-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: values.member_id,
        position_id: values.position_id,
        pole: values.pole,
        mandate_year: values.mandate_year,
      }),
    onSuccess: (_data, values) => {
      setShowCreate(false);
      setSelectedYear(values.mandate_year);
      invalidate();
    },
  });

  const updateMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.updateMandate(editing!.id, {
        position_id: values.position_id,
        pole: values.pole,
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

  // Click a mandate row to edit it. The member name stays a real link (handled by
  // isRowActivation), so it still navigates to the member instead of editing.
  function openEdit(e: MouseEvent<HTMLTableRowElement>, m: MandateListItem) {
    if (!isRowActivation(e) || !canManage) return;
    setEditing(m);
  }

  const officers = officersQuery.data;
  const years = mandateYearsQuery.data?.items ?? [];

  return (
    <div className="page">
      <PageHeader
        title="Mandat"
        subtitle="Bureau actuel et historique des mandats par année de mandat."
        actions={
          <PermissionGate permission="eticmembers.board.manage">
            <Button variant="primary" onClick={() => setShowCreate(true)}>
              + Créer un mandat
            </Button>
          </PermissionGate>
        }
      />

      <div className="card">
        <div className="card-header">
          <h2>Bureau actuel{officers?.mandate_year ? ` — ${officers.mandate_year}` : ""}</h2>
        </div>
        <QueryBoundary query={officersQuery}>
          {(data) => (
            <div className="card-body">
              <div className="detail-grid">
                <OfficerCard title="Président" officer={data.president ?? null} />
                <OfficerCard title="Trésorier" officer={data.treasurer ?? null} />
                <OfficerCard title="Secrétaire général" officer={data.secretary_general ?? null} />
              </div>
            </div>
          )}
        </QueryBoundary>
      </div>

      <div className="card">
        <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2>Mandats</h2>
          <div className="field" style={{ margin: 0, minWidth: 180 }}>
            <select
              aria-label="Année de mandat"
              value={selectedYear ?? ""}
              onChange={(e) => setSelectedYear(e.target.value)}
              disabled={years.length === 0}
            >
              {years.length === 0 ? <option value="">Aucune année</option> : null}
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>
        <QueryBoundary query={mandatesQuery}>
          {(data) => (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nom</th>
                    <th>Poste</th>
                    <th>Pôle</th>
                    <PermissionGate permission="eticmembers.board.manage">
                      <th style={{ width: 1 }}>Actions</th>
                    </PermissionGate>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((m) => (
                    <tr
                      key={m.id}
                      className={canManage ? "clickable-row" : undefined}
                      onClick={(e) => openEdit(e, m)}
                    >
                      <td>
                        <Link to={`/members/${m.member_id}`}>
                          {m.first_name} {m.last_name}
                        </Link>
                      </td>
                      <td>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          {m.position}
                          {m.is_board ? (
                            <Badge variant="primary" title="Conseil d'administration">
                              CA
                            </Badge>
                          ) : null}
                        </span>
                      </td>
                      <td>{poleLabel(m.pole)}</td>
                      <PermissionGate permission="eticmembers.board.manage">
                        <td>
                          <div className="row-actions">
                            <Button size="sm" variant="danger" onClick={() => setDeleting(m)}>
                              Supprimer
                            </Button>
                          </div>
                        </td>
                      </PermissionGate>
                    </tr>
                  ))}
                  {data.items.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-muted">
                        Aucun mandat pour cette année de mandat.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </QueryBoundary>
      </div>

      {showCreate ? (
        <MandateFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          initial={selectedYear ? { mandate_year: selectedYear } : undefined}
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
          lockedMemberId={editing.member_id}
          lockedMemberLabel={`${editing.first_name ?? ""} ${editing.last_name ?? ""} (${editing.email})`}
          initial={{
            member_id: editing.member_id,
            position_id: editing.position_id,
            pole: editing.pole,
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
          message={`Supprimer le mandat « ${deleting.position} » de ${deleting.first_name} ${deleting.last_name} pour ${deleting.mandate_year} ?`}
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => setDeleting(null)}
        />
      ) : null}
    </div>
  );
}
