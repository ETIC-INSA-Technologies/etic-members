import { useState } from "react";
import {
  CheckboxList,
  FormDialog,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@etic-insa/ui";
import { groupOptionLabel } from "../../components/MemberBadges";
import { useGroups } from "../../hooks/useGroups";
import { usePoles } from "../../hooks/usePoles";
import { MANDATE_TYPE_OPTIONS } from "../../types/api";
import type { MandateType } from "../../types/api";
import { CHECKBOX_LIST_CLASS } from "../../utils/checkboxList";
import { sameSet, sameText } from "../../utils/formDirty";

// Categories whose holder sits on the board — mirrors backend BOARD_CATEGORIES so the UI can
// preview the derived "fait partie du CA" flag before saving.
const BOARD_CATEGORIES = new Set<MandateType>([
  "president",
  "secretary_general",
  "treasurer",
  "board",
]);

export interface PositionFormValues {
  name: string;
  category: MandateType;
  /** Code of the pole this position belongs to (carried by the poste, not the mandate). */
  pole: string;
  description: string;
  groups: string[];
}

interface PositionFormModalProps {
  mode: "create" | "edit";
  initial?: Partial<PositionFormValues>;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (values: PositionFormValues) => Promise<unknown>;
  onClose: () => void;
}

const CATEGORY_ITEMS = MANDATE_TYPE_OPTIONS.map((t) => ({ value: t.value, label: t.label }));

export function PositionFormModal({ mode, initial, onSubmit, onClose }: PositionFormModalProps) {
  const groupsQuery = useGroups();
  const polesQuery = usePoles();
  const [name, setName] = useState(initial?.name ?? "");
  const [category, setCategory] = useState<MandateType>(initial?.category ?? "other");
  const [pole, setPole] = useState(initial?.pole ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [groups, setGroups] = useState<string[]>(initial?.groups ?? []);

  const isBoard = BOARD_CATEGORIES.has(category);
  const availableGroups = groupsQuery.data?.items ?? [];
  const poleItems = (polesQuery.data?.items ?? []).map((p) => ({ value: p.code, label: p.name }));

  return (
    <FormDialog
      modifie={
        !sameText(name, initial?.name) ||
        category !== (initial?.category ?? "other") ||
        pole !== (initial?.pole ?? "") ||
        !sameText(description, initial?.description) ||
        !sameSet(groups, initial?.groups ?? [])
      }
      titre={mode === "edit" ? "Modifier le poste" : "Créer un poste"}
      libelleEnvoyer={mode === "edit" ? "Enregistrer" : "Créer"}
      envoiDesactive={!name.trim() || !pole}
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() =>
        onSubmit({ name: name.trim(), category, pole, description: description.trim(), groups })
      }
    >
      <FormField libelle="Nom du poste" obligatoire>
        <Input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ex. Responsable DSI"
        />
      </FormField>
      <Select
        name="pole"
        required
        items={poleItems}
        value={pole || null}
        onValueChange={(value) => setPole(value ?? "")}
      >
        <FormField libelle="Pôle" obligatoire description="Le pôle auquel ce poste appartient.">
          <SelectTrigger className="w-full">
            <SelectValue placeholder="Sélectionner…" />
          </SelectTrigger>
        </FormField>
        <SelectContent>
          {poleItems.map((p) => (
            <SelectItem key={p.value} value={p.value}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        name="category"
        items={CATEGORY_ITEMS}
        value={category}
        onValueChange={(value) => setCategory(value as MandateType)}
      >
        <FormField
          libelle="Catégorie"
          description={
            isBoard
              ? "Ce poste fait partie du conseil d'administration (CA)."
              : "Ce poste ne fait pas partie du CA."
          }
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
        </FormField>
        <SelectContent>
          {CATEGORY_ITEMS.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormField libelle="Groupes de droits obligatoires">
        <CheckboxList
          className={CHECKBOX_LIST_CLASS}
          options={availableGroups.map((g) => ({
            valeur: g.code,
            libelle: groupOptionLabel(g),
          }))}
          valeurs={groups}
          onValeursChange={setGroups}
          vide="Aucun groupe disponible."
        />
      </FormField>
      <FormField libelle="Description (optionnelle)">
        <Textarea
          name="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
        />
      </FormField>
    </FormDialog>
  );
}
