import { Link } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";

export function NotFoundPage() {
  return (
    <div className="page">
      <EmptyState
        title="Page introuvable."
        description="Le lien est peut-être incomplet, ou la page a été déplacée."
        action={
          <Link className="btn" to="/">
            Retour à l'accueil
          </Link>
        }
      />
    </div>
  );
}
