import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  /** Muted line under the title. */
  subtitle?: ReactNode;
  /** Buttons rendered on the right (create, edit…). */
  actions?: ReactNode;
}

/** Standard page heading: title + optional subtitle on the left, actions on the right. */
export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {actions ? <div className="header-actions">{actions}</div> : null}
    </div>
  );
}
