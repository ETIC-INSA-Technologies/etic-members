import type { ReactNode } from "react";

interface SectionCardProps {
  title: ReactNode;
  /** Controls rendered on the right of the section header. */
  actions?: ReactNode;
  /** Extra class on the card, e.g. a page-specific spacing or span modifier. */
  className?: string;
  children: ReactNode;
}

/** A titled content section on a detail page: `.card` with a header and padded body. */
export function SectionCard({ title, actions, className, children }: SectionCardProps) {
  return (
    <div className={className ? `card ${className}` : "card"}>
      <div className="card-header">
        <h2>{title}</h2>
        {actions}
      </div>
      <div className="card-body">{children}</div>
    </div>
  );
}
