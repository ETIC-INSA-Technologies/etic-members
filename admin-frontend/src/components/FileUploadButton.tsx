import { useRef } from "react";
import type { ReactNode } from "react";
import { Button } from "./Button";
import type { ButtonVariant } from "./Button";
import { UploadIcon } from "./Icons";

interface FileUploadButtonProps {
  /** MIME filter passed to the hidden input (e.g. "application/pdf"). */
  accept: string;
  onSelect: (file: File) => void;
  /** Disables the button and shows `busyLabel` while an upload is in flight. */
  busy?: boolean;
  busyLabel?: string;
  variant?: ButtonVariant;
  children: ReactNode;
}

/**
 * A file picker that looks like a regular app button instead of the native
 * "Choisir un fichier" control. The `<input type="file">` stays hidden; its value
 * is reset after each pick so selecting the same file twice re-triggers `onSelect`.
 */
export function FileUploadButton({
  accept,
  onSelect,
  busy = false,
  busyLabel = "Envoi en cours…",
  variant = "default",
  children,
}: FileUploadButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      <Button
        className="btn-icon"
        variant={variant}
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {/* Same tray-and-arrow as the CSV import button: "send a file to the application" looks
            the same wherever it is offered. It spins while the upload is in flight, so the button
            shows progress rather than just going grey. */}
        <span className={busy ? "upload-icon-busy" : undefined} aria-hidden="true">
          <UploadIcon size={14} />
        </span>
        {busy ? busyLabel : children}
      </Button>
      <label style={{ display: "none" }}>
        {children}
        <input
          ref={inputRef}
          type="file"
          name="file-upload"
          accept={accept}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onSelect(file);
            e.target.value = "";
          }}
        />
      </label>
    </>
  );
}
