import type { ReactNode } from "react";

interface DetailItemProps {
  label: ReactNode;
  /** Value; a nullish value renders the muted em-dash placeholder. */
  children?: ReactNode;
}

/** One label/value pair inside a `.detail-grid`. */
export function DetailItem({ label, children }: DetailItemProps) {
  return (
    <div className="detail-item">
      <div className="label">{label}</div>
      <div className="value">{children ?? <span className="text-muted">—</span>}</div>
    </div>
  );
}
