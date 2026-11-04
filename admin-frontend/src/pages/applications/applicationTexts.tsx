import { CopyButton } from "@etic-insa/ui";
import type { ReactNode } from "react";
import { API_BASE_URL } from "../../config";
import { authorizeUrl } from "./envSnippet";

// Textes fixes de la fiche d'une application, communs à la page et à son squelette de
// chargement : leur longueur (4 à 6 lignes sur téléphone pour une description, deux lignes dans
// une colonne étroite) fait la hauteur de leur bloc, que des barres ne reproduisent pas.

export const DESCRIPTION_SECRET =
  "Le secret d'application n'est affiché qu'une fois, à sa création ou à sa régénération. Perdu, il ne peut qu'être régénéré.";

export const DESCRIPTION_DROITS_RATTACHES =
  "Les scopes de l'application : ils ouvrent les API d'ETIC Members (annuaire, lecture des droits…) et lui rendent visibles, chez ses utilisateurs, les droits d'un autre préfixe.";

/** `code` : le code de l'application, ou une barre tant qu'il n'est pas connu. */
export function DroitsPropresDescription({ code }: { code: ReactNode }) {
  return (
    <>
      Acquises sans rattachement : ce sont les permissions{" "}
      <span className="font-mono">{code}.*</span>. Elles se déclarent depuis Permissions et
      s'accordent aux membres via les groupes.
    </>
  );
}

/** « Ancien secret » d'une application active sans secret en sursis : le cas courant. */
export const ANCIEN_SECRET_AUCUN = "Aucun : seul le secret actuel est accepté.";

/**
 * La valeur de « URL d'autorisation » : l'URL du point d'entrée SSO, la même pour toutes les
 * applications (elle ne dépend que de l'API et de l'origine de l'admin), avec sa copie et la
 * variable où la mettre.
 */
export function AuthorizeUrlValue() {
  const url = authorizeUrl(API_BASE_URL, window.location.origin);
  return (
    <>
      <span className="flex items-center gap-1">
        <span className="min-w-0 font-mono text-xs break-all">{url}</span>
        <CopyButton valeur={url} libelle="Copier l'URL d'autorisation" />
      </span>
      <span className="block text-xs text-muted-foreground">
        Variable <span className="font-mono">ETIC_MEMBERS_AUTHORIZE_URL</span> de l'application
      </span>
    </>
  );
}
