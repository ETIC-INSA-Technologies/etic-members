import { useNavigate } from "react-router-dom";
import { Button } from "./Button";
import { ArrowLeftIcon } from "./Icons";

interface BackButtonProps {
  /** Where to go when there is no in-app history to return to (e.g. the detail
   * page was opened directly via a shared link or a browser refresh). */
  fallback: string;
  label?: string;
}

/**
 * A real "go back" button: returns to the previous page rather than a fixed route.
 * Renders as a standard {@link Button} (so it matches the sibling header actions)
 * with an animated arrow.
 */
export function BackButton({ fallback, label = "Retour" }: BackButtonProps) {
  const navigate = useNavigate();

  function goBack() {
    // history.length > 1 means the tab has a previous entry we can return to.
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallback);
    }
  }

  return (
    <Button className="btn-back btn-icon" onClick={goBack}>
      <span className="btn-back-arrow" aria-hidden="true">
        <ArrowLeftIcon size={14} />
      </span>
      {label}
    </Button>
  );
}
