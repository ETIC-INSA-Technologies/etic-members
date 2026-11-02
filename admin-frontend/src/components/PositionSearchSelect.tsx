import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { NO_AUTOFILL, SearchSelect, correspondance } from "@etic-insa/ui";
import type { SearchSelectProps } from "@etic-insa/ui";
import { usePoles } from "../hooks/usePoles";
import { positionsQueryOptions, usePositions } from "../hooks/usePositions";
import type { Position } from "../types/api";

type PositionSearchSelectProps = Omit<
  SearchSelectProps<Position>,
  | "valeur"
  | "onValeurChange"
  | "rechercher"
  | "libelleElement"
  | "idElement"
  | "rendreOption"
  | "vide"
> & {
  /** Identifiant du poste choisi, ou chaîne vide. */
  value: string;
  onChange: (positionId: string) => void;
};

/** Nombre de suggestions affichées. */
const SUGGESTION_LIMIT = 8;

/**
 * Choix d'un poste par recherche. La liste des postes est assez courte pour être chargée en
 * entier (`usePositions`) : la recherche filtre côté client sur le nom, le code et le pôle —
 * contrairement à `MemberSearchSelect`, qui interroge le serveur. Sert là où un `<select>`
 * ralentirait la saisie en série, comme le tableau de l'outil de passation.
 */
export function PositionSearchSelect({
  value,
  onChange,
  placeholder = "Rechercher un poste…",
  ...props
}: PositionSearchSelectProps) {
  const queryClient = useQueryClient();
  const positionsQuery = usePositions();
  const polesQuery = usePoles();

  const poleNameByCode = useMemo(
    () => new Map((polesQuery.data?.items ?? []).map((p) => [p.code, p.name])),
    [polesQuery.data],
  );
  const poleLabel = (position: Position) => poleNameByCode.get(position.pole) ?? position.pole;
  const selected = positionsQuery.data?.items.find((p) => p.id === value) ?? null;

  async function rechercher(texte: string): Promise<Position[]> {
    // Les postes déjà en cache, ou leur lecture si la liste s'ouvre avant leur arrivée.
    const { items } = await queryClient.ensureQueryData(positionsQueryOptions);
    // Une seule chaîne : une recherche à cheval sur le nom et le pôle trouve encore le poste.
    const correspond = correspondance(texte);
    const matches = items.filter((p) => correspond(`${p.name} ${p.code} ${poleLabel(p)}`));
    return matches.slice(0, SUGGESTION_LIMIT);
  }

  return (
    <SearchSelect<Position>
      {...NO_AUTOFILL}
      {...props}
      placeholder={placeholder}
      valeur={selected}
      onValeurChange={(position) => onChange(position?.id ?? "")}
      rechercher={rechercher}
      libelleElement={(position) => position.name}
      idElement={(position) => position.id}
      rendreOption={(position) => (
        <span className="flex min-w-0 flex-col">
          <span>{position.name}</span>
          <span className="truncate text-xs text-muted-foreground">{poleLabel(position)}</span>
        </span>
      )}
      // Filtrage local : rien à attendre entre deux frappes.
      delai={0}
      vide="Aucun poste trouvé."
    />
  );
}
