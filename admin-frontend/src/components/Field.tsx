import type { ReactNode } from "react";
import { RequiredMark } from "./RequiredMark";

interface FieldProps {
  label: ReactNode;
  /** id of the wrapped control, wired to the label's htmlFor. */
  htmlFor?: string;
  /** Shows the required asterisk next to the label (visual only — keep `required` on the input). */
  required?: boolean;
  /** Muted helper line rendered under the control. */
  help?: ReactNode;
  /** Extra class on the field wrapper, e.g. `field-narrow` for a short control in a row. */
  className?: string;
  children: ReactNode;
}

/**
 * A labelled form field: `label (+ required mark) / control / help text`.
 * The single way to lay out a field so spacing, label styling and the required
 * mark stay uniform across every form.
 */
export function Field({ label, htmlFor, required = false, help, className, children }: FieldProps) {
  return (
    <div className={className ? `field ${className}` : "field"}>
      <label htmlFor={htmlFor}>
        {label}
        {required ? <RequiredMark /> : null}
      </label>
      {children}
      {help ? <p className="help-text">{help}</p> : null}
    </div>
  );
}
