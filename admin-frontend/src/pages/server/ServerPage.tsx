import { useSearchParams } from "react-router-dom";
import { RequirePermission } from "../../components/RequirePermission";
import { MetricsTab } from "./MetricsTab";
import { ErrorsTab } from "./ErrorsTab";
import { BackupsTab } from "./BackupsTab";

const TABS = [
  { id: "metrics", label: "Métriques" },
  { id: "errors", label: "Erreurs" },
  { id: "backups", label: "Sauvegardes" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function ServerPage() {
  return (
    <RequirePermission anyOf={["logs.read"]}>
      <ServerPageContent />
    </RequirePermission>
  );
}

function ServerPageContent() {
  // Tab kept in the URL (?tab=) so a view can be bookmarked / shared.
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get("tab");
  const active: TabId = TABS.some((t) => t.id === requested) ? (requested as TabId) : "metrics";

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Gestion serveur</h1>
          <p>
            Santé de la plateforme : métriques système, erreurs serveur et état des sauvegardes.
          </p>
        </div>
      </div>

      <div className="tabs" role="tablist">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active === tab.id}
            className={`tab${active === tab.id ? " active" : ""}`}
            onClick={() => setSearchParams({ tab: tab.id }, { replace: true })}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {active === "metrics" ? <MetricsTab /> : null}
      {active === "errors" ? <ErrorsTab /> : null}
      {active === "backups" ? <BackupsTab /> : null}
    </div>
  );
}
