import type { FormEvent, ReactNode } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { ErrorBanner } from "./ErrorBanner";

/** Dialog width, chosen to match the form's complexity. */
export type FormModalSize = "sm" | "md" | "lg" | "wide";

const SIZE_CLASS: Record<FormModalSize, string> = {
  sm: "modal-sm",
  md: "",
  lg: "modal-lg",
  wide: "modal-wide",
};

interface FormModalProps {
  title: string;
  /** id linking the footer submit button to the form element. */
  formId: string;
  /** Dialog width: sm for a single field, lg for dense/two-column forms. */
  size?: FormModalSize;
  /** Disables the footer while the mutation runs and swaps the submit label. */
  busy: boolean;
  /** Mutation error rendered as an ErrorBanner at the top of the form. */
  error: unknown;
  submitLabel?: string;
  busyLabel?: string;
  /** Extra client-side validity gate for the submit button (on top of `busy`). */
  submitDisabled?: boolean;
  onSubmit: (e: FormEvent) => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The standard create/edit dialog: a Modal wrapping a form, with the uniform
 * "Annuler / Enregistrer" footer and mutation-error banner. Every *FormModal
 * builds on this so the footer behaviour (busy state, submit wiring) is
 * defined in exactly one place.
 */
export function FormModal({
  title,
  formId,
  size = "md",
  busy,
  error,
  submitLabel = "Enregistrer",
  busyLabel = "Enregistrement…",
  submitDisabled = false,
  onSubmit,
  onClose,
  children,
}: FormModalProps) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      className={SIZE_CLASS[size] || undefined}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={busy || submitDisabled}>
            {busy ? busyLabel : submitLabel}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={onSubmit}>
        <ErrorBanner error={error} />
        {children}
      </form>
    </Modal>
  );
}
