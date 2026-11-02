import type { ReactNode } from "react";
import { EmptyState, PageContainer } from "@etic-insa/ui";
import { ShieldAlertIcon } from "lucide-react";
import { useAuth } from "../auth/AuthContext";

interface RequirePermissionProps {
  anyOf: string[];
  children: ReactNode;
}

/**
 * Page-level convenience gate. If the user navigates directly to a URL for a
 * section their `/me` permissions don't cover, show a clear message instead
 * of letting every request in the page 403. Purely cosmetic: the API still
 * enforces permissions server-side on every call.
 */
export function RequirePermission({ anyOf, children }: RequirePermissionProps) {
  const { hasPermission } = useAuth();
  const allowed = anyOf.length === 0 || anyOf.some((p) => hasPermission(p));
  if (!allowed) {
    return (
      <PageContainer>
        <EmptyState
          icone={ShieldAlertIcon}
          titre="Accès refusé"
          description={`Vous n'avez pas la permission nécessaire (${anyOf.join(" ou ")}) pour accéder à cette section.`}
        />
      </PageContainer>
    );
  }
  return <>{children}</>;
}
