import { PageContainer, PageHeader } from "@etic-insa/ui";
import { RequirePermission } from "../../components/RequirePermission";
import { PolesSection } from "./PolesSection";
import { PositionsSection } from "./PositionsSection";

export function PolesPage() {
  return (
    <RequirePermission anyOf={["eticmembers.org.read", "eticmembers.org.manage"]}>
      <PageContainer>
        <PageHeader titre="Pôles et postes" />
        <PolesSection />
        <PositionsSection />
      </PageContainer>
    </RequirePermission>
  );
}
