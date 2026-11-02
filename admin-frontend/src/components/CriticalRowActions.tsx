import type { ReactNode } from "react";
import { DeleteButton, IconToggle } from "@etic-insa/ui";
import { LockIcon } from "lucide-react";
import type { ErreurApi } from "@etic-insa/auth";
import type { ConfirmableDeleteAction } from "../hooks/useConfirmableDelete";
import { protectedDeleteLock } from "../utils/deleteConflict";
import type { Protectable } from "../utils/deleteConflict";

/** Un groupe, une permission : ce qui porte le tag critique et se supprime en deux temps. */
export interface CriticalItem extends Protectable {
  id: string;
}

/**
 * Ce que les actions d'une ligne lisent de la page. Par contexte plutôt que par les colonnes :
 * des colonnes recréées à chaque bascule remonteraient les cellules, et le bouton pressé
 * perdrait le focus. Valeur à mémoriser : un objet neuf redessinerait toutes les lignes.
 */
export interface CriticalRowState<T> {
  isSuperadmin: boolean;
  /** Élément dont le tag critique est en cours d'enregistrement. */
  pendingCriticalId?: string;
  onToggleCritical: (item: T) => void;
  deletion: ConfirmableDeleteAction<T>;
  /** Après une suppression réussie : invalider les listes touchées par la cascade. */
  onDeleted: () => void;
}

/** Les phrases d'un type d'élément. */
export interface CriticalRowConfig<T> {
  /** Début de phrase : « Groupe », « Permission ». */
  nature: string;
  /** Avec son déterminant : « ce groupe », « cette permission ». */
  demonstratif: string;
  /** Titre de la confirmation : « Supprimer le groupe ». */
  titreSuppression: string;
  /** Ce qui nomme l'élément dans le libellé de la bascule. */
  nom: (item: T) => string;
  /** La question de la confirmation, ou son escalade quand le backend a demandé confirmation. */
  question: (item: T, conflict: ErreurApi | null) => ReactNode;
}

/**
 * Actions d'une ligne de groupe ou de permission : bascule du tag critique (super administrateur
 * seulement) et suppression en deux temps, verrouillées d'après `is_core` / `is_system`.
 */
export function CriticalRowActions<T extends CriticalItem>({
  item,
  state,
  config,
}: {
  item: T;
  state: CriticalRowState<T>;
  config: CriticalRowConfig<T>;
}) {
  const { deletion } = state;
  return (
    <div className="flex items-center justify-end gap-1">
      {state.isSuperadmin ? (
        <IconToggle
          actif={!!item.is_system}
          onActifChange={() => state.onToggleCritical(item)}
          icone={LockIcon}
          libelle={`${config.nature} critique : ${config.nom(item)}`}
          infobulles={{
            activer: `Marquer ${config.demonstratif} comme critique`,
            desactiver: `Retirer le tag critique de ${config.demonstratif}`,
          }}
          enCours={state.pendingCriticalId === item.id}
          verrou={
            item.is_core
              ? `${config.nature} indispensable à l'application : tag critique inamovible`
              : undefined
          }
        />
      ) : null}
      <DeleteButton
        libelle={config.demonstratif}
        verrou={protectedDeleteLock(item, config.nature)}
        // Une escalade en attente ne survit ni à la fermeture ni à une autre ligne.
        onOuvertChange={deletion.reset}
        confirmation={{
          titre: config.titreSuppression,
          description: config.question(item, deletion.conflict),
          libelleConfirmer: deletion.conflict ? "Supprimer quand même" : "Confirmer",
        }}
        onSupprimer={async () => {
          if ((await deletion.run(item)) === false) return false;
          state.onDeleted();
        }}
      />
    </div>
  );
}
