import type { ReactNode } from "react";

interface EmptyStateProps {
  title: ReactNode;
  /** A sentence of context: why it is empty, what will fill it. */
  description?: ReactNode;
  /** The action that fills the void (create the first item…), when the viewer may take it. */
  action?: ReactNode;
  icon?: ReactNode;
}

/**
 * What a list, card or page shows when it has nothing to show: a short title, optionally why,
 * and the way out. One component so every empty place reads the same.
 */
export function EmptyState({ title, description, action, icon }: EmptyStateProps) {
  return (
    <div className="empty-state">
      {icon ? <div className="empty-state-icon">{icon}</div> : null}
      <p className="empty-state-title">{title}</p>
      {description ? <p className="empty-state-text">{description}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
