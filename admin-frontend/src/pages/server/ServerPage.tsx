import { useSearchParams } from "react-router-dom";
import { PageContainer, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger } from "@etic-insa/ui";
import { RequirePermission } from "../../components/RequirePermission";
import { MetricsTab } from "./MetricsTab";
import { ErrorsTab } from "./ErrorsTab";
import { BackupsTab } from "./BackupsTab";
import { StorageTab } from "./StorageTab";

// `court` : libellé affiché sur téléphone, où le long passait seul sur une seconde ligne
// d'onglets ; le nom accessible reste le libellé complet.
const TABS = [
  { id: "metrics", label: "Métriques" },
  { id: "errors", label: "Erreurs" },
  { id: "backups", label: "Sauvegardes" },
  { id: "storage", label: "Stockage interne", court: "Stockage" },
] as const;

type TabId = (typeof TABS)[number]["id"];

function isTabId(value: unknown): value is TabId {
  return TABS.some((t) => t.id === value);
}

export function ServerPage() {
  return (
    <RequirePermission anyOf={["eticmembers.system.manage"]}>
      <ServerPageContent />
    </RequirePermission>
  );
}

function ServerPageContent() {
  // Onglet gardé dans l'URL (?tab=) : une vue se met en favori et se partage.
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const active: TabId = isTabId(requested) ? requested : "metrics";

  return (
    <PageContainer>
      <PageHeader titre="Gestion serveur" />

      {/* Seul l'onglet actif est monté : chacun lance ses requêtes à l'ouverture. */}
      <Tabs
        value={active}
        onValueChange={(value) => {
          if (isTabId(value)) setSearchParams({ tab: value }, { replace: true });
        }}
        className="gap-4"
      >
        {/* Quatre onglets ne tiennent pas toujours sur un téléphone : ils passent à la ligne
            (un défilement couperait le trait de l'onglet actif, dessiné sous la barre). */}
        <TabsList
          variant="line"
          className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto"
        >
          {TABS.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id} className="h-7 flex-none">
              {"court" in tab ? (
                <>
                  <span className="sm:hidden" aria-hidden="true">
                    {tab.court}
                  </span>
                  <span className="max-sm:sr-only">{tab.label}</span>
                </>
              ) : (
                tab.label
              )}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="metrics">
          <MetricsTab />
        </TabsContent>
        <TabsContent value="errors">
          <ErrorsTab />
        </TabsContent>
        <TabsContent value="backups">
          <BackupsTab />
        </TabsContent>
        <TabsContent value="storage">
          <StorageTab />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
