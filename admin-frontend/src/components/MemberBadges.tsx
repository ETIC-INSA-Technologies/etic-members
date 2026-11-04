import { Badge, cn, StatusBadge, Toggletip } from "@etic-insa/ui";
import type { StatusTon } from "@etic-insa/ui";
import { LockIcon, ShieldIcon } from "lucide-react";
import type { ReactNode } from "react";
import { MEMBER_STATUS_LABELS } from "../types/api";
import type { MemberStatus } from "../types/api";

/*
 * Badges et marqueurs propres à Members, sur les composants d'@etic-insa/ui.
 */

const STATUS_TON: Record<MemberStatus, StatusTon> = {
  active: "success",
  alumni: "neutral",
  disabled: "destructive",
};

/** Statut d'un compte : actif, alumni, désactivé. */
export function MemberStatusBadge({ status }: { status: MemberStatus }) {
  return (
    <StatusBadge ton={STATUS_TON[status] ?? "neutral"}>
      {MEMBER_STATUS_LABELS[status] ?? status}
    </StatusBadge>
  );
}

/** Un état oui / non, dit en toutes lettres (« Vérifié », « Non vérifié »). */
export function BoolBadge({
  value,
  trueLabel,
  falseLabel,
}: {
  value: boolean;
  trueLabel: string;
  falseLabel: string;
}) {
  return (
    <StatusBadge ton={value ? "success" : "destructive"}>{value ? trueLabel : falseLabel}</StatusBadge>
  );
}

/**
 * Appartenance d'un poste au conseil d'administration. Le libellé est toujours « CA » : vert
 * au conseil, neutre sinon (jamais rouge, ce n'est pas une erreur) ; le nom accessible et
 * l'infobulle disent lequel des deux.
 */
export function BoardBadge({ isBoard }: { isBoard: boolean }) {
  const titre = isBoard ? "Membre du conseil d'administration" : "Hors conseil d'administration";
  return (
    <Badge variant={isBoard ? "success" : "secondary"} title={titre} aria-label={titre}>
      CA
    </Badge>
  );
}

/** À côté du nom d'un super administrateur (détenteur de `*`). */
export function SuperadminBadge() {
  return (
    <Badge
      className="bg-superadmin/10 text-superadmin dark:bg-superadmin/20"
      title="Super administrateur - accès total"
    >
      Superadmin
    </Badge>
  );
}

/**
 * Icône de marquage expliquée par une bulle (`Toggletip` : l'allure de l'infobulle shadcn,
 * ouverte aussi au toucher et au focus clavier). Elle reste une image nommée pour les
 * lecteurs d'écran : son nom porte l'explication, que la bulle ne fait que répéter.
 */
function IconeExpliquee({ title, className, children }: { title: string; className: string; children: ReactNode }) {
  return (
    <Toggletip
      explication={title}
      render={<span role="img" aria-label={title} />}
      texteLu=""
      className={cn("inline-flex shrink-0 rounded-sm", className)}
    >
      {children}
    </Toggletip>
  );
}

/**
 * Cadenas d'un élément critique (`is_system`), protégé contre la suppression. `title` peut
 * nommer ce qui est protégé (« Droit critique », « Poste critique »).
 */
export function CriticalLock({
  title = "Élément critique du système - protégé contre la suppression",
  infobulle = true,
}: {
  title?: string;
  /** Faux dans le libellé d'une case à cocher : le cadenas y est lu avec le libellé, et une
   *  bulle y prendrait le clic qui doit cocher la case. */
  infobulle?: boolean;
}) {
  const icone = <LockIcon className="size-3" aria-hidden />;
  if (!infobulle) {
    return (
      <span role="img" aria-label={title} className="inline-flex shrink-0 text-warning">
        {icone}
      </span>
    );
  }
  return (
    <IconeExpliquee title={title} className="text-warning">
      {icone}
    </IconeExpliquee>
  );
}

/** Nom d'un groupe dans une liste de cases, suivi de son cadenas s'il est critique. */
export function groupOptionLabel(group: { name: string; is_system?: boolean | null }) {
  return (
    <span className="flex items-center gap-1">
      {group.name}
      {/* L'espace sépare le nom du cadenas dans le nom de la case. */}
      {group.is_system ? (
        <>
          {" "}
          <CriticalLock title="Groupe critique" infobulle={false} />
        </>
      ) : null}
    </span>
  );
}

/** Bouclier : élément indispensable à l'application, jamais supprimable. */
export function CoreShield() {
  const title =
    "Élément indispensable au fonctionnement de l'application - suppression impossible";
  return (
    <IconeExpliquee title={title} className="text-info">
      <ShieldIcon className="size-3" aria-hidden />
    </IconeExpliquee>
  );
}
