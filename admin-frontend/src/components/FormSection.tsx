import type { ReactNode } from "react";

interface FormSectionProps {
  /** Optional small heading introducing the group of fields. */
  title?: ReactNode;
  children: ReactNode;
}

/**
 * Groups related fields under a small heading inside a form. Used when a dialog
 * carries several distinct kinds of information so the form reads as sections
 * rather than one flat list. Purely presentational — no effect on form logic.
 */
export function FormSection({ title, children }: FormSectionProps) {
  return (
    <section className="form-section">
      {title ? <h3 className="form-section-title">{title}</h3> : null}
      {children}
    </section>
  );
}
