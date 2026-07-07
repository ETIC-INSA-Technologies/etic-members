import { useEffect, useState } from "react";
import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCurrentOfficers, useMandatesByYear, useSchoolYears } from "../../hooks/useMandate";
import { usePoles } from "../../hooks/usePoles";
import { mandateApi } from "../../api/mandate";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { MandateFormModal } from "./MandateFormModal";
import type { MandateFormValues } from "./MandateFormModal";
import { getCurrentSchoolYear } from "../../utils/schoolYear";
import { useAuth } from "../../auth/AuthContext";
import { isRowActivation } from "../../utils/rowActivation";
import { mandateTypeLabel } from "../../types/api";
import type { MandateListItem, Officer } from "../../types/api";

export function MandatePage() {
  return (
    <RequirePermission anyOf={["board.read", "president.read"]}>
      <MandatePageContent />
    </RequirePermission>
  );
}

function OfficerCard({ title, officer }: { title: string; officer: Officer | null }) {
  return (
    <div className="detail-item">
      <div className="label">{title}</div>
      <div className="value">
        {officer ? (
          <Link to={`/members/${officer.member_id}`}>
            {officer.first_name} {officer.last_name}
          </Link>
        ) : (
          <span className="text-muted">Non défini</span>
        )}
      </div>
    </div>
  );
}

function MandatePageContent() {
  const officersQuery = useCurrentOfficers();
  const schoolYearsQuery = useSchoolYears();
  const polesQuery = usePoles();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  const canManage = hasPermission("board.manage");

  // Mandates store the pole *code*; show its human label (fall back to the code).
  const poleLabel = (code: string) =>
    polesQuery.data?.items.find((p) => p.code === code)?.name ?? code;

  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<MandateListItem | null>(null);
  const [deleting, setDeleting] = useState<MandateListItem | null>(null);

  // Default the selector to the most recent year (or the current school year) once loaded.
  useEffect(() => {
    if (selectedYear !== null) return;
    const years = schoolYearsQuery.data?.items;
    if (!years) return;
    setSelectedYear(years[0] ?? getCurrentSchoolYear());
  }, [schoolYearsQuery.data, selectedYear]);

  const mandatesQuery = useMandatesByYear(selectedYear);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["current-officers"] });
    queryClient.invalidateQueries({ queryKey: ["mandate-school-years"] });
    queryClient.invalidateQueries({ queryKey: ["mandates"] });
    queryClient.invalidateQueries({ queryKey: ["members"] });
  };

  const createMutation = useMutation({
    mutationFn: (values: MandateFormValues) =>
      mandateApi.createMandate({
        member_id: values.member_id,
        type: values.type,
        title: values.title || undefined,
        pole: values.pole,
        school_year: values.school_year,
      }),
    onSuccess: (_data, values) => {
      setShowCreate(false);
      setSelectedYear(values.school_year);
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

  // Click a mandate row to edit it. The member name stays a real link (handled by
  // isRowActivation), so it still navigates to the member instead of editing.
  function openEdit(e: MouseEvent<HTMLTableRowElement>, m: MandateListItem) {
    if (!isRowActivation(e) || !canManage) return;
    setEditing(m);
  }

  const officers = officersQuery.data;
  const years = schoolYearsQuery.data?.items ?? [];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Mandat</h1>
          <p>Bureau actuel et historique des mandats par année scolaire.</p>
        </div>
        <PermissionGate permission="board.manage">
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Créer un mandat
          </button>
        </PermissionGate>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Bureau actuel{officers?.school_year ? ` — ${officers.school_year}` : ""}</h2>
        </div>
        <div className="card-body">
          {officersQuery.isLoading ? (
            <Loading />
          ) : officersQuery.isError ? (
            <ErrorBanner error={officersQuery.error} />
          ) : (
            <div className="detail-grid">
              <OfficerCard title="Président" officer={officers?.president ?? null} />
              <OfficerCard title="Trésorier" officer={officers?.treasurer ?? null} />
              <OfficerCard
                title="Secrétaire général"
                officer={officers?.secretary_general ?? null}
              />
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2>Mandats</h2>
          <div className="field" style={{ margin: 0, minWidth: 180 }}>
            <select
              aria-label="Année scolaire"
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
        {mandatesQuery.isLoading ? (
          <Loading />
        ) : mandatesQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={mandatesQuery.error} />
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>Type</th>
                  <th>Libellé</th>
                  <th>Pôle</th>
                  <PermissionGate permission="board.manage">
                    <th style={{ width: 1 }}>Actions</th>
                  </PermissionGate>
                </tr>
              </thead>
              <tbody>
                {mandatesQuery.data?.items.map((m) => (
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
                    <td>{mandateTypeLabel(m.type)}</td>
                    <td>{m.role}</td>
                    <td>{poleLabel(m.pole)}</td>
                    <PermissionGate permission="board.manage">
                      <td>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => setDeleting(m)}
                          >
                            Supprimer
                          </button>
                        </div>
                      </td>
                    </PermissionGate>
                  </tr>
                ))}
                {mandatesQuery.data?.items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-muted">
                      Aucun mandat pour cette année scolaire.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate ? (
        <MandateFormModal
          mode="create"
          busy={createMutation.isPending}
          error={createMutation.error}
          initial={selectedYear ? { school_year: selectedYear } : undefined}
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
          message={`Supprimer le mandat « ${mandateTypeLabel(deleting.type)} » de ${deleting.first_name} ${deleting.last_name} pour ${deleting.school_year} ?`}
          confirmLabel="Supprimer"
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate()}
          onCancel={() => setDeleting(null)}
        />
      ) : null}
    </div>
  );
}
