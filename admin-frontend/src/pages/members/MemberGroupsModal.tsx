import { useState } from "react";
import { CheckboxList, FormDialog, FormField } from "@etic-insa/ui";
import { groupOptionLabel } from "../../components/MemberBadges";
import { useGroups } from "../../hooks/useGroups";
import type { InheritedGroup } from "../../types/api";
import { CHECKBOX_LIST_CLASS } from "../../utils/checkboxList";
import { sameSet } from "../../utils/formDirty";

interface MemberGroupsModalProps {
  /** Groups granted directly to the member; pre-checked and editable. */
  initialGroups: string[];
  /** Groups imposed by the member's position: shown checked but locked. */
  inheritedGroups: InheritedGroup[];
  /**
   * Receives the full set of direct groups the member should end up with. Le dialogue attend la
   * promesse (`mutateAsync`) : erreur affichée en tête s'il échoue, fermeture s'il aboutit.
   */
  onSubmit: (codes: string[]) => Promise<unknown>;
  onClose: () => void;
}

/** Picks the groups of rights attached to a member, mirroring a position's group picker. */
export function MemberGroupsModal({
  initialGroups,
  inheritedGroups,
  onSubmit,
  onClose,
}: MemberGroupsModalProps) {
  const groupsQuery = useGroups();
  const [groups, setGroups] = useState<string[]>(initialGroups);

  const inheritedByCode = new Map(inheritedGroups.map((g) => [g.code, g]));
  const availableGroups = groupsQuery.data?.items ?? [];

  // The list shows inherited groups checked, but only direct ones are edited: a box that changed
  // is never an inherited one (it is locked), so keep the direct groups that are also inherited
  // and take the rest from the list.
  function changeGroups(checked: string[]) {
    setGroups((prev) => [
      ...new Set([
        ...prev.filter((code) => inheritedByCode.has(code)),
        ...checked.filter((code) => !inheritedByCode.has(code)),
      ]),
    ]);
  }

  return (
    <FormDialog
      modifie={!sameSet(groups, initialGroups)}
      titre="Groupes du membre"
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit(groups)}
    >
      <FormField
        libelle="Groupes de droits"
        description="Un groupe imposé par le poste du membre ne peut pas être décoché ici."
      >
        <CheckboxList
          className={CHECKBOX_LIST_CLASS}
          options={availableGroups.map((g) => {
            const inherited = inheritedByCode.get(g.code);
            return {
              valeur: g.code,
              disabled: inherited !== undefined,
              description: inherited
                ? `Groupe imposé par le poste « ${inherited.position_name} » : il ne peut pas être retiré manuellement.`
                : undefined,
              libelle: groupOptionLabel(g),
            };
          })}
          // An inherited group is held even though it is not a direct one: show it checked.
          valeurs={[...new Set([...groups, ...inheritedByCode.keys()])]}
          onValeursChange={changeGroups}
          vide="Aucun groupe disponible."
        />
      </FormField>
    </FormDialog>
  );
}
