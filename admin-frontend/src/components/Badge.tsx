import type { ReactNode } from "react";

export type BadgeVariant = "neutral" | "success" | "danger" | "warning" | "primary" | "superadmin";

const VARIANT_CLASS: Record<BadgeVariant, string> = {
  neutral: "",
  success: "badge-success",
  danger: "badge-danger",
  warning: "badge-warning",
  primary: "badge-primary",
  superadmin: "badge-superadmin",
};

interface BadgeProps {
  variant?: BadgeVariant;
  title?: string;
  children: ReactNode;
}

/**
 * The single source of truth for pill-shaped tags. Domain-specific badges
 * (status, account type, critical…) build on this — see StatusBadge.tsx.
 */
export function Badge({ variant = "neutral", title, children }: BadgeProps) {
  const classes = ["badge", VARIANT_CLASS[variant]].filter(Boolean).join(" ");
  return (
    <span className={classes} title={title}>
      {children}
    </span>
  );
}
