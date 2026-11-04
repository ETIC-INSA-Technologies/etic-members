import { RequirePermission } from "../../components/RequirePermission";
import { MemberListView } from "./MemberListView";

export function FunctionalAccountsPage() {
  return (
    <RequirePermission anyOf={["eticmembers.members.read"]}>
      <MemberListView
        accountType="functional"
        title="Comptes fonctionnels"
        subtitle="Comptes rattachés à un poste (ex. responsable.dsi@) et non à une personne."
        createLabel="Ajouter un compte fonctionnel"
        // Une poignée de boîtes de poste (responsable.dsi@…), pas une page de 25 : trois
        // lignes fantômes, pour que le tableau ne se replie pas de 25 lignes à l'arrivée.
        loadingRows={3}
      />
    </RequirePermission>
  );
}
