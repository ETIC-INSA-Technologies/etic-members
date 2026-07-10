import { useState } from "react";
import type { FormEvent } from "react";
import { FormModal } from "../../components/FormModal";
import { Field } from "../../components/Field";
import { CheckboxPicker } from "../../components/CheckboxPicker";
import { CriticalLock } from "../../components/StatusBadge";
import { useGroups } from "../../hooks/useGroups";
import type { InheritedGroup } from "../../types/api";

interface MemberGroupsModalProps {
  /** Groups granted directly to the member; pre-checked and editable. */
  initialGroups: string[];
  /** Groups imposed by the member's position: shown checked but locked. */
  inheritedGroups: InheritedGroup[];
  busy: boolean;
  error: unknown;
  /** Receives the full set of direct groups the member should end up with. */
  onSubmit: (codes: string[]) => void;
  onClose: () => void;
}

/** Picks the groups of rights attached to a member, mirroring a position's group picker. */
export function MemberGroupsModal({
  initialGroups,
  inheritedGroups,
  busy,
  error,
  onSubmit,
  onClose,
}: MemberGroupsModalProps) {
  const groupsQuery = useGroups();
  const [groups, setGroups] = useState<string[]>(initialGroups);

  const inheritedByCode = new Map(inheritedGroups.map((g) => [g.code, g]));
  const availableGroups = groupsQuery.data?.items ?? [];

  function toggleGroup(code: string) {
    setGroups((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(groups);
  }

  return (
    <FormModal
      title="Groupes du membre"
      formId="member-groups-form"
      busy={busy}
      error={error}
      onSubmit={handleSubmit}
      onClose={onClose}
    >
      <Field
        label="Groupes de droits"
        help="Un groupe imposé par le poste du membre ne peut pas être décoché ici."
      >
        <CheckboxPicker
          options={availableGroups.map((g) => {
            const inherited = inheritedByCode.get(g.code);
            return {
              key: g.code,
              disabled: inherited !== undefined,
              title: inherited
                ? `Groupe imposé par le poste « ${inherited.position_name} » : il ne peut pas être retiré manuellement.`
                : undefined,
              label: (
                <>
                  {g.name}
                  {g.is_system ? <CriticalLock title="Groupe critique" /> : null}
                </>
              ),
            };
          })}
          // An inherited group is held even though it is not a direct one: show it checked.
          selected={[...groups, ...inheritedGroups.map((g) => g.code)]}
          onToggle={toggleGroup}
          empty="Aucun groupe disponible."
        />
      </Field>
    </FormModal>
  );
}
