import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { ErrorBanner } from "./ErrorBanner";
import { NO_AUTOFILL } from "../utils/noAutofill";

/**
 * Stronger gate for the most destructive actions: the confirm button stays disabled until the
 * user types `expected` — which the dialog deliberately does not display, so it cannot just be
 * copied (e.g. the number of members about to be deleted, read off the selection bar).
 */
export interface TypedConfirmation {
  expected: string;
  /** Instruction above the input, e.g. « Saisissez en chiffres le nombre de membres… ». */
  label: string;
  /** Shown once the typed value is complete but wrong. */
  mismatchMessage: string;
  /** Restrict the on-screen keyboard to digits. */
  numeric?: boolean;
}

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  /** Extra content under the message, e.g. the list of items the action affects. */
  details?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /**
   * Failure of the confirmed action. Rendered inside the dialog: the dialog stays
   * open on error, so a banner rendered by the page behind it would be hidden by
   * the modal overlay and the action would look like it failed silently.
   */
  error?: unknown;
  typedConfirmation?: TypedConfirmation;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  details,
  confirmLabel = "Confirmer",
  danger = true,
  busy = false,
  error,
  typedConfirmation,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();

  const value = typed.trim();
  const matches = !typedConfirmation || value === typedConfirmation.expected;
  // Flag a mismatch only once the entry is as long as the answer (or longer): no red text
  // while the first of two digits is still being typed.
  const mismatch =
    typedConfirmation !== undefined &&
    !matches &&
    value.length >= typedConfirmation.expected.length;
  const canConfirm = matches && !busy;

  // This component renders the Modal, so this effect runs after the Modal has focused its
  // panel: the field wins, and the user can type straight away.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <Modal
      title={title}
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Annuler
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={!canConfirm}
          >
            {busy ? "…" : confirmLabel}
          </Button>
        </>
      }
    >
      {error ? <ErrorBanner error={error} /> : null}
      <p>{message}</p>
      {details}
      {typedConfirmation ? (
        <div className="field typed-confirmation">
          <label htmlFor={inputId}>{typedConfirmation.label}</label>
          <input
            ref={inputRef}
            id={inputId}
            name="typed-confirmation"
            type="text"
            inputMode={typedConfirmation.numeric ? "numeric" : undefined}
            {...NO_AUTOFILL}
            spellCheck={false}
            value={typed}
            disabled={busy}
            aria-invalid={mismatch || undefined}
            aria-describedby={mismatch ? hintId : undefined}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canConfirm) {
                e.preventDefault();
                onConfirm();
              }
            }}
          />
          {mismatch ? (
            <p className="help-text field-error" id={hintId} role="alert">
              {typedConfirmation.mismatchMessage}
            </p>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
