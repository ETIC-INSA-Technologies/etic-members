import { useState } from "react";
import type { ReactNode } from "react";
import {
  CheckboxList,
  ErrorBanner,
  FormField,
  Loading,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@etic-insa/ui";
import { CriticalLock } from "./MemberBadges";
import { usePermissionPrefixes, usePermissions } from "../hooks/usePermissions";
import { useAppLabel } from "../hooks/useAppLabel";
import type { Permission } from "../types/api";
import { CHECKBOX_LIST_CLASS } from "../utils/checkboxList";

interface PermissionPickerProps {
  label: ReactNode;
  help?: ReactNode;
  /** Codes cochés. */
  selected: string[];
  onSelectedChange: (codes: string[]) => void;
  /** Droits absents de la grille (ceux qu'on ne peut pas choisir ici). */
  exclude?: (permission: Permission) => boolean;
  /** Une raison fige la case dans son état actuel ; elle s'affiche sous le droit. */
  lockReason?: (permission: Permission) => string | undefined;
}

/**
 * Un ensemble de droits : une grille de cases filtrée par application. Composant à part pour que
 * le catalogue des droits ne soit chargé que pendant que le formulaire qui le contient est ouvert.
 */
export function PermissionPicker({ label, help, ...grille }: PermissionPickerProps) {
  return (
    <FormField libelle={label} description={help}>
      <GrilleDesDroits {...grille} />
    </FormField>
  );
}

/**
 * Contrôle du champ : filtre et cases. Il reçoit de `FormField` l'`id` visé par le libellé, qu'il
 * pose sur le groupe de cases ; `CheckboxList` lit lui-même le reste dans le contexte du champ
 * (libellé cité, aide).
 */
function GrilleDesDroits({
  id,
  selected,
  onSelectedChange,
  exclude,
  lockReason,
}: Omit<PermissionPickerProps, "label" | "help"> & { id?: string }) {
  // Restreint la grille à une application. La sélection ne dépend pas du filtre : un droit coché
  // sous une application reste coché pendant qu'on en parcourt une autre.
  const [appFilter, setAppFilter] = useState<string | null>(null);
  const appLabel = useAppLabel();
  const prefixesQuery = usePermissionPrefixes();
  // Le catalogue entier, pas une page : c'est un sélecteur, pas une liste à parcourir.
  const permissionsQuery = usePermissions({ limit: 200, app: appFilter ?? undefined });
  const permissions = (permissionsQuery.data?.items ?? []).filter((p) => !exclude?.(p));
  const filtres = [
    { value: null, label: "Toutes les applications" },
    ...(prefixesQuery.data?.items ?? []).map((prefix) => ({
      value: prefix,
      label: appLabel(prefix),
    })),
  ];

  return (
    <div className="flex flex-col gap-2">
      <Select items={filtres} value={appFilter} onValueChange={setAppFilter}>
        <SelectTrigger aria-label="Limiter aux droits d'une application" className="w-full sm:w-64">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {filtres.map((filtre) => (
            <SelectItem key={filtre.value ?? ""} value={filtre.value}>
              {filtre.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {permissionsQuery.isError ? (
        // Jamais « Aucun droit disponible. » pour un catalogue qui n'a pas pu être chargé.
        <ErrorBanner erreur={permissionsQuery.error} />
      ) : permissionsQuery.isLoading ? (
        <Loading />
      ) : (
        <CheckboxList
          id={id}
          className={`${CHECKBOX_LIST_CLASS} sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]`}
          options={permissions.map((p) => {
            const reason = lockReason?.(p);
            return {
              valeur: p.code,
              disabled: Boolean(reason),
              description: reason,
              libelle: (
                <span className="flex min-w-0 flex-col">
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{p.code}</span>
                    {/* L'espace sépare le code du nom du cadenas dans le nom de la case. */}
                    {p.is_system ? (
                      <>
                        {" "}
                        <CriticalLock title="Droit critique" infobulleNative={false} />
                      </>
                    ) : null}
                  </span>
                  {p.name && p.name !== p.code ? (
                    <> <span className="text-xs text-muted-foreground">{p.name}</span></>
                  ) : null}
                </span>
              ),
            };
          })}
          valeurs={selected}
          onValeursChange={onSelectedChange}
          vide="Aucun droit disponible."
        />
      )}
    </div>
  );
}
