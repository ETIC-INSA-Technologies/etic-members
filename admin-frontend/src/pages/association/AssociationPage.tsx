import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCurrentBoard, useCurrentPresident } from "../../hooks/useAssociation";
import { associationApi } from "../../api/association";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { PermissionGate } from "../../components/PermissionGate";
import { RequirePermission } from "../../components/RequirePermission";
import { MandateFormModal } from "./MandateFormModal";
import { ApiError } from "../../api/client";
import type { MandateCreateRequest } from "../../types/api";

export function AssociationPage() {
  return (
    <RequirePermission anyOf={["board.read", "president.read"]}>
      <AssociationPageContent />
    </RequirePermission>
  );
}

function AssociationPageContent() {
  const presidentQuery = useCurrentPresident();
  const boardQuery = useCurrentBoard();
  const queryClient = useQueryClient();
  const [showMandateForm, setShowMandateForm] = useState(false);

  const createMandateMutation = useMutation({
    mutationFn: (values: MandateCreateRequest) => associationApi.createMandate(values),
    onSuccess: () => {
      setShowMandateForm(false);
      queryClient.invalidateQueries({ queryKey: ["current-president"] });
      queryClient.invalidateQueries({ queryKey: ["current-board"] });
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  const presidentNotSet =
    presidentQuery.isError && presidentQuery.error instanceof ApiError && presidentQuery.error.status === 404;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Association</h1>
          <p>Président actuel, conseil d'administration et mandats.</p>
        </div>
        <PermissionGate permission="board.manage">
          <button type="button" className="btn btn-primary" onClick={() => setShowMandateForm(true)}>
            + Créer un mandat
          </button>
        </PermissionGate>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Président actuel</h2>
        </div>
        <div className="card-body">
          {presidentQuery.isLoading ? (
            <Loading />
          ) : presidentNotSet ? (
            <p className="text-muted">Aucun président actuel défini.</p>
          ) : presidentQuery.isError ? (
            <ErrorBanner error={presidentQuery.error} />
          ) : presidentQuery.data ? (
            <div className="detail-grid">
              <div className="detail-item">
                <div className="label">Nom</div>
                <div className="value">
                  <Link to={`/members/${presidentQuery.data.id}`}>
                    {presidentQuery.data.first_name} {presidentQuery.data.last_name}
                  </Link>
                </div>
              </div>
              <div className="detail-item">
                <div className="label">E-mail</div>
                <div className="value">{presidentQuery.data.email}</div>
              </div>
              <div className="detail-item">
                <div className="label">Pôle</div>
                <div className="value">{presidentQuery.data.mandate.pole}</div>
              </div>
              <div className="detail-item">
                <div className="label">Année scolaire</div>
                <div className="value">{presidentQuery.data.mandate.school_year}</div>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2>Conseil d'administration actuel</h2>
        </div>
        {boardQuery.isLoading ? (
          <Loading />
        ) : boardQuery.isError ? (
          <div className="card-body">
            <ErrorBanner error={boardQuery.error} />
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nom</th>
                  <th>E-mail</th>
                  <th>Rôle</th>
                  <th>Pôle</th>
                  <th>Année scolaire</th>
                </tr>
              </thead>
              <tbody>
                {boardQuery.data?.items.map((m) => (
                  <tr key={`${m.id}-${m.role}-${m.school_year}`}>
                    <td>
                      <Link to={`/members/${m.id}`}>
                        {m.first_name} {m.last_name}
                      </Link>
                    </td>
                    <td>{m.email}</td>
                    <td>{m.role}</td>
                    <td>{m.pole}</td>
                    <td>{m.school_year}</td>
                  </tr>
                ))}
                {boardQuery.data?.items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-muted">
                      Aucun membre du conseil d'administration pour l'année en cours.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showMandateForm ? (
        <MandateFormModal
          busy={createMandateMutation.isPending}
          error={createMandateMutation.error}
          onClose={() => {
            setShowMandateForm(false);
            createMandateMutation.reset();
          }}
          onSubmit={(values) => createMandateMutation.mutate(values)}
        />
      ) : null}
    </div>
  );
}
