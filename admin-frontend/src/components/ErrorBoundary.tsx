import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { Button } from "./Button";

/**
 * Le filet sous le rendu.
 *
 * Les erreurs *réseau* sont bien traitées ailleurs (`QueryBoundary` + `ErrorBanner`), mais une
 * exception levée pendant un rendu n'a, elle, aucun filet : React démonte tout l'arbre et laisse
 * une page blanche, sans un mot — avec, dans le même arbre, le brouillon local en cours de
 * préparation. Un écran blanc n'est pas seulement laid : il donne à croire à une panne du serveur
 * et fait recharger la page, ce qui est justement ce qui perd le travail.
 *
 * D'où deux boundaries dans l'application :
 * - une **par page**, à l'intérieur du `Layout` : la barre de navigation survit, l'erreur est
 *   cantonnée à la page, et le reste de l'application reste utilisable ;
 * - une **à la racine**, qui rattrape ce qui casserait le `Layout` lui-même.
 *
 * `resetKey` (la route courante) remonte le boundary quand on change de page : sans elle, une
 * page cassée resterait cassée jusqu'au rechargement, même après avoir navigué ailleurs.
 */
interface Props {
  children: ReactNode;
  /** Changer cette valeur réinitialise le boundary (typiquement : le chemin de la route). */
  resetKey?: string;
  /** Contexte affiché à l'admin (« la page », « l'application »). */
  scope?: string;
}

interface State {
  error: Error | null;
  /** La `resetKey` du dernier rendu, pour repérer un changement de route sans effet de bord. */
  resetKey: string | undefined;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Rien à envoyer à un service externe ici : la console est le seul journal du navigateur,
    // et une trace y vaut mieux qu'un écran muet.
    console.error("Erreur de rendu", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="page">
        <div className="alert alert-error" role="alert">
          <div>
            <strong>Une erreur inattendue s'est produite dans {this.props.scope ?? "la page"}.</strong>{" "}
            Ce n'est pas une panne du serveur : les données déjà enregistrées sont intactes.
          </div>
          <p>
            Si vous étiez en train de préparer un import ou une passation, votre brouillon est
            enregistré sur le serveur : rouvrez l'utilitaire, il vous proposera de le reprendre.
          </p>
          <details>
            <summary>Détails techniques</summary>
            <pre className="mono">
              {error.message}
              {error.stack ? `\n\n${error.stack}` : ""}
            </pre>
          </details>
          <div className="import-actions">
            <Button onClick={() => this.setState({ error: null })}>Réessayer</Button>
            <Button variant="primary" onClick={() => window.location.assign("/")}>
              Retour à l'accueil
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
