import { useNavigate } from "react-router-dom";
import { Button } from "../../components/Button";
import { UploadIcon } from "../../components/Icons";
import { RequirePermission } from "../../components/RequirePermission";
import { MemberListView } from "./MemberListView";

export function MembersListPage() {
  const navigate = useNavigate();
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberListView
        accountType="person"
        title="Comptes membres"
        subtitle="Rechercher, filtrer et administrer les membres de l'association."
        createLabel="+ Ajouter un membre"
        extraActions={
          <Button
            className="btn-icon"
            onClick={() => navigate("/members/import")}
            title="Ajouter plusieurs membres depuis un fichier CSV"
          >
            <UploadIcon />
            Importer un CSV
          </Button>
        }
      />
    </RequirePermission>
  );
}
