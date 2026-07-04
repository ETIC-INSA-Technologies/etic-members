import { Link } from "react-router-dom";

export function NotFoundPage() {
  return (
    <div className="page">
      <div className="empty-state">
        <p>Page introuvable.</p>
        <Link className="btn" to="/members">
          Retour à l'accueil
        </Link>
      </div>
    </div>
  );
}
