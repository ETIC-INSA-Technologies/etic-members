import { RequirePermission } from "../../components/RequirePermission";
import { MemberListView } from "./MemberListView";

export function MembersListPage() {
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberListView
        accountType="person"
        title="Comptes membres"
        subtitle="Rechercher, filtrer et administrer les membres de l'association."
        createLabel="+ Ajouter un membre"
      />
    </RequirePermission>
  );
}
