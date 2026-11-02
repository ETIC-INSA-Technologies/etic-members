import { useQueryClient } from "@tanstack/react-query";
import { NO_AUTOFILL, SearchSelect } from "@etic-insa/ui";
import type { SearchSelectProps } from "@etic-insa/ui";
import { membersApi } from "../api/members";
import { memberDisplayName } from "../utils/memberName";
import type { Member, MembersListParams } from "../types/api";

type MemberSearchSelectProps = Omit<
  SearchSelectProps<Member>,
  | "valeur"
  | "onValeurChange"
  | "rechercher"
  | "libelleElement"
  | "idElement"
  | "rendreOption"
  | "vide"
> & {
  /** Membre choisi, ou null. Gardé par l'appelant : il survit à un nouveau rendu. */
  value: Member | null;
  onChange: (member: Member | null) => void;
};

/** Nombre de suggestions demandées au serveur : une liste que personne ne fait défiler. */
const SUGGESTION_LIMIT = 4;

/** Paramètres de `GET /members` pour une recherche : mêmes champs que la liste des membres. */
function searchParams(texte: string): MembersListParams {
  return {
    search: texte || undefined,
    account_type: "person",
    status: "active",
    sort_by: "name",
    sort_dir: "asc",
    limit: SUGGESTION_LIMIT,
    offset: 0,
  };
}

/** Une même recherche resservie depuis le cache pendant ce délai (plusieurs sélecteurs d'une
 *  page, réouverture de la liste). */
const SEARCH_STALE_MS = 30_000;

/** « Nom (e-mail) » ; l'e-mail seul quand le membre n'a pas de nom (il en tient lieu). */
function libelleMembre(member: Member): string {
  const nom = memberDisplayName(member);
  return nom === member.email ? nom : `${nom} (${member.email})`;
}

/**
 * Choix d'un membre actif par recherche côté serveur, sur le nom, le prénom et l'e-mail.
 *
 * Un `<select>` ne tient pas ici : l'association compte des centaines de membres, et la liste
 * native ne cherche que sur le début du libellé. Le `SearchSelect` d'@etic-insa/ui porte
 * l'anti-rebond, les états de chargement, d'échec et de liste vide.
 *
 * Les autres attributs (`id`, `aria-*`, `required`…) vont au `SearchSelect` : dans un
 * `FormField`, il lit lui-même le contexte du champ.
 */
export function MemberSearchSelect({
  value,
  onChange,
  placeholder = "Rechercher un membre…",
  ...props
}: MemberSearchSelectProps) {
  const queryClient = useQueryClient();
  // Par le cache de react-query, sous la clé de `useMembers` : une recherche déjà faite (ou la
  // liste de suggestions à l'ouverture) n'est pas redemandée au serveur.
  const rechercherMembres = async (texte: string) => {
    const params = searchParams(texte);
    const page = await queryClient.fetchQuery({
      queryKey: ["members", params],
      queryFn: ({ signal }) => membersApi.list(params, signal),
      staleTime: SEARCH_STALE_MS,
    });
    return page.items;
  };
  return (
    <SearchSelect<Member>
      {...NO_AUTOFILL}
      {...props}
      placeholder={placeholder}
      valeur={value}
      onValeurChange={onChange}
      rechercher={rechercherMembres}
      libelleElement={libelleMembre}
      idElement={(member) => member.id}
      rendreOption={(member) => (
        <span className="flex min-w-0 flex-col">
          <span>{memberDisplayName(member)}</span>
          {memberDisplayName(member) === member.email ? null : (
            <span className="truncate text-xs text-muted-foreground">{member.email}</span>
          )}
        </span>
      )}
      vide="Aucun membre trouvé."
    />
  );
}
