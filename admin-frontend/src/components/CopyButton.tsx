import { useEffect, useRef, useState } from "react";
import { Button } from "./Button";
import type { ButtonSize } from "./Button";

interface CopyButtonProps {
  /** Text written to the clipboard when clicked. */
  value: string;
  /** Label shown in the idle state. Defaults to "Copier". */
  label?: string;
  /** Label shown briefly after a successful copy. Defaults to "Copié !". */
  copiedLabel?: string;
  size?: ButtonSize;
  /** Called after a successful copy — for callers that must know the value left the page
   *  (e.g. a one-time secret whose dialog stops warning once it has been taken). */
  onCopied?: () => void;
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

/** Button that copies `value` to the clipboard and shows transient feedback. */
export function CopyButton({
  value,
  label = "Copier",
  copiedLabel = "Copié !",
  size = "sm",
  onCopied,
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

  return (
    <Button size={size} onClick={handleCopy} aria-live="polite">
      {copied ? copiedLabel : label}
    </Button>
  );
}
