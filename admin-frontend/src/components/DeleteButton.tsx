import { Button } from "./Button";
import type { ButtonSize } from "./Button";
import { TrashIcon } from "./Icons";

interface DeleteButtonProps {
  onClick: () => void;
  disabled?: boolean;
  /**
   * What is being deleted, e.g. "ce groupe". Becomes the tooltip and the accessible name
   * ("Supprimer ce groupe") — mandatory, since the button carries no visible text.
   */
  label: string;
  /**
   * Why the button is disabled. Replaces the tooltip so a locked button still explains
   * itself on hover, instead of promising an action it will refuse.
   */
  lockedReason?: string;
  size?: ButtonSize;
  /**
   * Render the plain word "Supprimer" instead of the bin. Reserved for a page header, where
   * the button sits in a row of text buttons ("Modifier", "Désactiver") and an icon would be
   * the odd one out — and where destroying the whole record deserves to be spelled out.
   */
  withLabel?: boolean;
}

/**
 * The one way to offer a delete: a bin icon, no label.
 *
 * Icon-only because "Supprimer" repeated down a table's action column is noise — the icon is
 * recognised faster and keeps the row narrow. The wording moves to the tooltip and to the
 * confirmation dialog, which is where the user actually reads what they are about to destroy.
 *
 * The icon form is a ghost button: grey at rest, red only under the pointer. A column of red
 * bins read as a column of alarms; the colour now confirms the target instead of shouting.
 */
export function DeleteButton({
  onClick,
  disabled,
  label,
  lockedReason,
  size = "sm",
  withLabel = false,
}: DeleteButtonProps) {
  const title = lockedReason ?? `Supprimer ${label}`;
  return (
    <Button
      className={withLabel ? undefined : "btn-square btn-ghost-danger"}
      variant={withLabel ? "danger" : "ghost"}
      size={size}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={`Supprimer ${label}`}
    >
      {withLabel ? "Supprimer" : <TrashIcon size={size === "sm" ? 14 : 16} />}
    </Button>
  );
}
