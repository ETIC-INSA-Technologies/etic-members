import { useEffect, useRef, useState } from "react";
import { Button } from "./Button";
import type { ButtonSize } from "./Button";
import { CheckIcon, ClipboardIcon } from "./Icons";

interface CopyButtonProps {
  /** Text written to the clipboard when clicked. */
  value: string;
  /** What gets copied, as the tooltip and accessible name. Defaults to "Copier". */
  label?: string;
  /** Tooltip and accessible name shown briefly after a successful copy. Defaults to "Copié !". */
  copiedLabel?: string;
  size?: ButtonSize;
  /** Called after a successful copy — for callers that must know the value left the page
   *  (e.g. a one-time secret whose dialog stops warning once it has been taken). */
  onCopied?: () => void;
  className?: string;
}

/** Best-effort clipboard write: uses the async Clipboard API when available and
 * falls back to a hidden textarea + execCommand for older/insecure contexts. */
async function writeToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the legacy path */
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * The one way to offer a copy: a square clipboard icon, no visible label.
 *
 * Icon-only because a « Copier » word next to a value pushed the button onto its own line
 * (a URL in a narrow column) and repeated a word the glyph already says. The wording moves to
 * the tooltip and the accessible name; after a copy the icon turns into a check mark for two
 * seconds, and the name says « Copié ! », announced through a polite live region.
 */
export function CopyButton({
  value,
  label = "Copier",
  copiedLabel = "Copié !",
  size = "sm",
  onCopied,
  className,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    const ok = await writeToClipboard(value);
    if (!ok) return;
    setCopied(true);
    onCopied?.();
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setCopied(false), 2000);
  }

  const name = copied ? copiedLabel : label;
  const iconSize = size === "sm" ? 14 : 16;
  return (
    <Button
      size={size}
      className={["btn-square", "btn-copy", copied ? "is-copied" : "", className]
        .filter(Boolean)
        .join(" ")}
      onClick={handleCopy}
      title={name}
      aria-label={name}
    >
      {copied ? <CheckIcon size={iconSize} /> : <ClipboardIcon size={iconSize} />}
      <span className="sr-only" aria-live="polite">
        {copied ? copiedLabel : ""}
      </span>
    </Button>
  );
}
