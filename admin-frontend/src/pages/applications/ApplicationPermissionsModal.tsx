import { useState } from "react";
import { FormDialog } from "@etic-insa/ui";
import { PermissionPicker } from "../../components/PermissionPicker";
import { sameSet } from "../../utils/formDirty";
import type { Application, Permission } from "../../types/api";

interface ApplicationPermissionsModalProps {
  application: Application;
  /** Codes déjà rattachés à l'application, cochés à l'ouverture. */
  initialPermissions: string[];
  /** Sans `critical.manage`, un droit critique ne peut être ni rattaché ni retiré. */
  canManageCritical: boolean;
  /**
   * Enregistrement. Le dialogue attend la promesse (`mutateAsync`) : champs figés pendant
   * l'envoi, erreur affichée en tête s'il échoue, fermeture (`onClose`) s'il aboutit.
   */
  onSubmit: (permissions: string[]) => Promise<unknown>;
  onClose: () => void;
}

/**
 * Les droits rattachés à une application (ses scopes). `*` et le préfixe propre de
 * l'application sont absents de la grille : le backend refuse les deux, aucun de ces liens ne
 * changerait ce que voit l'application.
 */
export function ApplicationPermissionsModal({
  application,
  initialPermissions,
  canManageCritical,
  onSubmit,
  onClose,
}: ApplicationPermissionsModalProps) {
  const [permissions, setPermissions] = useState<string[]>(initialPermissions);

  const exclude = (p: Permission) => p.code === "*" || p.code.startsWith(`${application.code}.`);
  const count = permissions.length;
  const s = count > 1 ? "s" : "";

  return (
    <FormDialog
      modifie={!sameSet(permissions, initialPermissions)}
      titre="Droits de l'application"
      taille="xl"
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      onEnvoyer={() => onSubmit(permissions)}
    >
      <PermissionPicker
        label="Droits rattachés"
        help={
          <>
            {count > 0 ? `${count} droit${s} sélectionné${s}. ` : "Aucun droit rattaché. "}
            Les droits préfixés par <span className="font-mono">{application.code}.</span> lui
            sont acquis sans rattachement.
          </>
        }
        selected={permissions}
        onSelectedChange={setPermissions}
        exclude={exclude}
        lockReason={(p) =>
          p.is_system && !canManageCritical
            ? "Droit critique : le rattacher ou le retirer exige eticmembers.critical.manage"
            : undefined
        }
      />
    </FormDialog>
  );
}
