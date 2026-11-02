import { useNavigate } from "react-router-dom";
import { TooltipButton } from "@etic-insa/ui";
import { UploadIcon } from "lucide-react";
import { RequirePermission } from "../../components/RequirePermission";
import { MemberListView } from "./MemberListView";

export function MembersListPage() {
  const navigate = useNavigate();
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberListView
        accountType="person"
        title="Comptes membres"
        createLabel="Ajouter un membre"
        extraActions={
          <TooltipButton
            variant="outline"
            infobulle="Ajouter plusieurs membres depuis un fichier CSV"
            onClick={() => navigate("/members/import")}
          >
            <UploadIcon data-icon="inline-start" />
            Importer un CSV
          </TooltipButton>
        }
      />
    </RequirePermission>
  );
}
