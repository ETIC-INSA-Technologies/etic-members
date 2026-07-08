import { PageHeader } from "../../components/PageHeader";
import { RequirePermission } from "../../components/RequirePermission";
import { PolesSection } from "./PolesSection";
import { PositionsSection } from "./PositionsSection";

export function PolesPage() {
  return (
    <RequirePermission anyOf={["eticmembers.settings.read", "eticmembers.settings.manage"]}>
      <div className="page">
        <PageHeader
          title="Pôles et postes"
          subtitle="Pôles d'organisation et postes officiels de l'association (fonctions et droits associés)."
        />

        <div className="card">
          <PolesSection />
        </div>

        <div className="card">
          <PositionsSection />
        </div>
      </div>
    </RequirePermission>
  );
}
