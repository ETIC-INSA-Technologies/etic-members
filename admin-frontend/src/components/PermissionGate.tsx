import type { ReactNode } from "react";
import { useAuth } from "../auth/AuthContext";

interface PermissionGateProps {
  permission: string;
  children: ReactNode;
  /** Render this instead of nothing when the permission is missing. */
  fallback?: ReactNode;
}

/**
 * UI-only convenience gate: hides admin actions the current user's `/me`
 * permissions don't list. This is NOT a security boundary — the server is
 * authoritative and re-checks every mutation (ARCHITECTURE.md §9); this only
 * avoids showing controls that would just 403.
 */
export function PermissionGate({ permission, children, fallback = null }: PermissionGateProps) {
  const { hasPermission } = useAuth();
  if (!hasPermission(permission)) return <>{fallback}</>;
  return <>{children}</>;
}
