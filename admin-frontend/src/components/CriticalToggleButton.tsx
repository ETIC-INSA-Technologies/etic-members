import { Button } from "./Button";
import { LockIcon } from "./Icons";

interface CriticalToggleButtonProps {
  /** Whether the entity currently carries the "critical" (is_system) tag. */
  isCritical: boolean;
  /** Disables the button while the toggle mutation is in flight. */
  busy: boolean;
  /** Object of the "Marquer … comme critique" tooltip, e.g. "ce groupe". */
  entityLabel: string;
  /** Locks the toggle with an explanatory tooltip (e.g. core permissions, whose
   * critical tag can never be removed — the backend refuses it too). */
  lockedReason?: string;
  onToggle: () => void;
}

/**
 * The super-administrateur-only button that adds or removes the "critical" (is_system) tag on a
 * group or permission. It draws the very padlock the tag itself uses (`<CriticalLock>`), so the
 * control and the marker it flips read as the same object.
 *
 * Without a label the button has to carry its own state: `aria-pressed` states it for assistive
 * tech, and the CSS lights the padlock in the tag's amber when the tag is on, greys it when it is
 * off. The tooltip and `aria-label` always spell out what a click would do.
 */
export function CriticalToggleButton({
  isCritical,
  busy,
  entityLabel,
  lockedReason,
  onToggle,
}: CriticalToggleButtonProps) {
  const action = isCritical
    ? `Retirer le tag critique de ${entityLabel}`
    : `Marquer ${entityLabel} comme critique`;

  return (
    <Button
      className="btn-square btn-critical"
      variant="ghost"
      size="sm"
      disabled={busy || !!lockedReason}
      aria-pressed={isCritical}
      onClick={onToggle}
      title={lockedReason ?? action}
      aria-label={action}
    >
      <LockIcon size={14} />
    </Button>
  );
}
