import { RequirePermission } from "../../components/RequirePermission";
import { MemberListView } from "./MemberListView";

export function FunctionalAccountsPage() {
  return (
    <RequirePermission anyOf={["members.read"]}>
      <MemberListView
        accountType="functional"
        title="Comptes fonctionnels"
        subtitle="Comptes rattachés à un poste (ex. responsable.dsi@) et non à une personne : sans mandat ni bulletin d'adhésion."
        createLabel="+ Ajouter un compte fonctionnel"
      />
    </RequirePermission>
  );
}
