import { useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, ConfirmDialog, DataTableBulkActions } from "@etic-insa/ui";
import type { ActionDialogue, DataTableInstance, DataTableUnite } from "@etic-insa/ui";
import { BanIcon, CircleCheckIcon, TrashIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "../../auth/AuthContext";
import { membersApi } from "../../api/members";
import { ErreurApi } from "@etic-insa/auth";
import { memberDisplayName } from "../../utils/memberName";
import { MEMBER_STATUS_LABELS } from "../../types/api";
import type {
  Member,
  MemberBulkAction,
  MemberBulkFilters,
  MemberBulkStatus,
  MemberMatchingPreview,
} from "../../types/api";

const STATUS_OF: Record<Exclude<MemberBulkAction, "delete">, MemberBulkStatus> = {
  disable: "disabled",
  enable: "active",
};

/** Mirrors the server: what each action changes, among the members it targets. A status
 * change is never a toggle — it leaves alone those already in the status it sets. */
const CHANGES: Record<MemberBulkAction, (m: Member) => boolean> = {
  delete: () => true,
  disable: (m) => m.status !== "disabled",
  enable: (m) => m.status === "disabled",
};

const WORDING: Record<
  MemberBulkAction,
  {
    bouton: string;
    verbe: string;
    participe: string;
    refus: string;
    nom: string;
    /** What follows the question: « Supprimer les membres suivants ? <consequence> ». */
    consequence: (many: boolean) => string;
  }
> = {
  delete: {
    bouton: "Supprimer",
    verbe: "supprimer",
    participe: "supprimé",
    refus: "Suppression impossible",
    nom: "une suppression groupée",
    consequence: (many) =>
      `Cette action est irréversible : ${many ? "ces comptes et leur" : "ce compte et son"} historique (mandats, groupes, codes de connexion) seront supprimés de la base de données.`,
  },
  disable: {
    bouton: "Désactiver",
    verbe: "désactiver",
    participe: "désactivé",
    refus: "Désactivation impossible",
    nom: "une désactivation groupée",
    consequence: (many) =>
      many
        ? "Ils perdront l'accès aux applications satellites et leurs sessions en cours seront fermées."
        : "Ce compte perdra l'accès aux applications satellites et ses sessions en cours seront fermées.",
  },
  enable: {
    bouton: "Réactiver",
    verbe: "réactiver",
    participe: "réactivé",
    refus: "Réactivation impossible",
    nom: "une réactivation groupée",
    consequence: (many) =>
      `${many ? "Ils retrouveront" : "Ce compte retrouvera"} l'accès aux applications satellites, au statut « Actif ».`,
  },
};

/** The bar's buttons, in order: the reversible actions first. */
const BUTTONS: { action: MemberBulkAction; Icon: LucideIcon; variant: "outline" | "destructive" }[] =
  [
    // Simple shapes, legible at 16 px (the « power » pair, crossed out, was not).
    { action: "disable", Icon: BanIcon, variant: "outline" },
    { action: "enable", Icon: CircleCheckIcon, variant: "outline" },
    { action: "delete", Icon: TrashIcon, variant: "destructive" },
  ];

/** « 3 comptes, déjà désactivés, restent tels quels. » — those a status change skips. */
function unchangedNote(action: MemberBulkAction, n: number) {
  const s = n > 1 ? "s" : "";
  const etat = action === "disable" ? `déjà désactivé${s}` : `non désactivé${s}`;
  return `${n} compte${s}, ${etat}, ${n > 1 ? "restent" : "reste"} tel${s} quel${s}.`;
}

/** The open dialog: the confirmation of an action on the checked rows, or on « tous les
 * éléments » — the latter frozen when the dialog opens, so a refetch behind it changes neither
 * the target nor the number to type. Only a 409 `count_mismatch` replaces it, with a fresh
 * preview: `previousCount` is the number the admin had confirmed, to tell them it changed.
 * Or a notice — a refusal, nothing to do, a failed preview — whose one action is offered. */
type Pending =
  | { kind: "ids"; action: MemberBulkAction }
  | {
      kind: "all";
      action: MemberBulkAction;
      filters: MemberBulkFilters;
      preview: MemberMatchingPreview;
      previousCount?: number;
    }
  | {
      kind: "notice";
      titre: string;
      description: ReactNode;
      /** The accounts concerned, listed under the description, and the list's name. */
      elements?: { libelle: string; noms: string[] };
      children?: ReactNode;
      libelle: string;
      onConfirmer: ActionDialogue;
    };

type Target = { ids: string[] } | { filters: MemberBulkFilters; expected: number };

function run(action: MemberBulkAction, target: Target): Promise<unknown> {
  if ("ids" in target) {
    return action === "delete"
      ? membersApi.bulkRemove(target.ids)
      : membersApi.bulkSetStatus(target.ids, STATUS_OF[action]);
  }
  return action === "delete"
    ? membersApi.removeMatching(target.filters, target.expected)
    : membersApi.setStatusMatching(target.filters, STATUS_OF[action], target.expected);
}

interface MemberBulkActionsProps {
  table: DataTableInstance<Member>;
  unite: DataTableUnite;
  /** « membre » or « compte ». */
  noun: string;
  /** The list's filters: « tous les éléments » sends them instead of ids. */
  filters: MemberBulkFilters;
  /** The checked rows of the page. */
  selected: Member[];
  /** « Tous les éléments » (other pages included), as confirmed by the table. */
  allMatching: boolean;
  groupName: (code: string) => string;
  /** Uncheck these rows (the ones an action refuses). */
  onDeselect: (ids: string[]) => void;
  /** After a successful action: the members it targeted may have left the list. */
  onDone: (action: MemberBulkAction, target: Target) => void;
}

/**
 * The bulk actions of the member list: delete, disable, reactivate — each one direction,
 * never a toggle. Any row can be checked (one's own account and protected members included,
 * for actions that accept them); each action then refuses what it cannot do, says why, and
 * offers to uncheck it — the server stays the authority and refuses the same.
 */
export function MemberBulkActions({
  table,
  unite,
  noun,
  filters,
  selected,
  allMatching,
  groupName,
  onDeselect,
  onDone,
}: MemberBulkActionsProps) {
  const { me, hasPermission } = useAuth();
  const canManageCritical = hasPermission("eticmembers.critical.manage");
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const [preparing, setPreparing] = useState<MemberBulkAction | null>(null);

  const mutation = useMutation({
    mutationFn: ({ action, target }: { action: MemberBulkAction; target: Target }) =>
      run(action, target),
    onSuccess: (_result, { action, target }) => {
      setPending(null);
      onDone(action, target);
      queryClient.invalidateQueries({ queryKey: ["members"] });
    },
    // A 409 (the list changed since the preview) or any refusal: refresh the counts shown,
    // the dialog keeps the server's message.
    onError: () => queryClient.invalidateQueries({ queryKey: ["members"] }),
  });

  const fetchPreview = (target: MemberBulkFilters, action: MemberBulkAction) =>
    queryClient.fetchQuery({
      // Sous « members » : invalidée avec la liste après une action.
      queryKey: ["members", "matching-preview", target, action],
      queryFn: () => membersApi.previewMatching(target, action),
      staleTime: 0,
    });

  /** « Tous les éléments »: the confirmation, frozen on this preview — or, when it leaves
   * nobody to change (on the first preview as after a 409), say so instead. */
  const openAll = (
    action: MemberBulkAction,
    target: MemberBulkFilters,
    preview: MemberMatchingPreview,
    previousCount?: number,
  ) => {
    if (preview.affected > 0) {
      setPending({ kind: "all", action, filters: target, preview, previousCount });
      return;
    }
    setPending({
      kind: "notice",
      titre: `Aucun ${noun} à ${WORDING[action].verbe}`,
      description: `Aucun des ${noun}s de la liste ne sera ${WORDING[action].participe}.`,
      children: (
        <AllMatchingSummary
          preview={preview}
          filters={target}
          action={action}
          noun={noun}
          groupName={groupName}
        />
      ),
      libelle: "Tout désélectionner",
      onConfirmer: () => table.options.meta?.toutDeselectionner(),
    });
  };

  /** Ids mode: who the action changes, and who among them it refuses — one's own account
   * (never among those an « enable » changes: a logged-in account is never disabled) and
   * the protected members out of reach. */
  const plan = (action: MemberBulkAction) => {
    const changed = selected.filter(CHANGES[action]);
    const self = changed.find((m) => m.id === me?.member_id);
    const locked = canManageCritical ? [] : changed.filter((m) => m.is_protected && m !== self);
    return { changed, self, locked };
  };

  const refusal = (action: MemberBulkAction, self: Member | undefined, locked: Member[]) => {
    const w = WORDING[action];
    const blocked = [...(self ? [self] : []), ...locked];
    const reasons = [
      self
        ? `Votre propre compte fait partie de la sélection : il ne peut pas faire partie d'${w.nom}.`
        : null,
      locked.length > 1
        ? `${locked.length} comptes protégés (superadministrateurs ou détenteurs de la permission critique) en font partie : les ${w.verbe} requiert la permission critique.`
        : locked.length === 1
          ? `Un compte protégé (superadministrateur ou détenteur de la permission critique) en fait partie : le ${w.verbe} requiert la permission critique.`
          : null,
    ];
    setPending({
      kind: "notice",
      titre: w.refus,
      description: reasons.filter(Boolean).join(" "),
      // Only the protected accounts are listed: one's own is already named by the description.
      elements:
        locked.length > 0
          ? { libelle: "Comptes protégés", noms: locked.map((m) => memberDisplayName(m)) }
          : undefined,
      libelle: blocked.length > 1 ? "Les retirer de la sélection" : "Le retirer de la sélection",
      onConfirmer: () => onDeselect(blocked.map((m) => m.id)),
    });
  };

  const start = async (action: MemberBulkAction) => {
    if (!allMatching) {
      const { self, locked } = plan(action);
      if (self || locked.length > 0) refusal(action, self, locked);
      else setPending({ kind: "ids", action });
      return;
    }
    setPreparing(action);
    try {
      openAll(action, filters, await fetchPreview(filters, action));
    } catch (error) {
      setPending({
        kind: "notice",
        titre: "Aperçu indisponible",
        description:
          error instanceof Error
            ? error.message
            : "Le nombre de comptes concernés n'a pas pu être calculé.",
        libelle: "Réessayer",
        onConfirmer: () => {
          void start(action);
        },
      });
    } finally {
      setPreparing(null);
    }
  };

  // Ids mode: each status action is offered only if it changes someone. « Tous les
  // éléments »: as the status filter allows (a list of disabled members is only reactivated).
  const statusFilter = filters.status;
  // Ids mode, dialog open: the checked members the action changes.
  const changed = pending && pending.kind !== "notice" ? plan(pending.action).changed : [];
  const offers = (action: MemberBulkAction) =>
    action === "delete" ||
    (allMatching
      ? action === "enable"
        ? !statusFilter || statusFilter === "disabled"
        : statusFilter !== "disabled"
      : selected.some(CHANGES[action]));

  return (
    <>
      <DataTableBulkActions table={table} unite={unite}>
        {BUTTONS.filter(({ action }) => offers(action)).map(({ action, Icon, variant }) => (
          <Button
            key={action}
            variant={variant}
            size="sm"
            enCours={preparing === action}
            disabled={preparing !== null || mutation.isPending}
            onClick={() => void start(action)}
          >
            <Icon data-icon="inline-start" />
            {WORDING[action].bouton}
          </Button>
        ))}
      </DataTableBulkActions>

      {pending?.kind === "notice" ? (
        <ConfirmDialog
          ouvert
          onOuvertChange={(ouvert) => {
            if (!ouvert) setPending(null);
          }}
          titre={pending.titre}
          description={pending.description}
          elements={pending.elements?.noms}
          libelleElements={pending.elements?.libelle}
          libelleConfirmer={pending.libelle}
          destructif={false}
          onConfirmer={pending.onConfirmer}
        >
          {pending.children}
        </ConfirmDialog>
      ) : null}

      {/* Ids mode: a refetch behind the dialog (after an error) may leave no checked member to
          change — nothing left to confirm. */}
      {pending && pending.kind !== "notice" && (pending.kind === "all" || changed.length > 0) ? (
        <ActionConfirmation
          pending={pending}
          changed={changed}
          unchanged={selected.length - changed.length}
          noun={noun}
          groupName={groupName}
          onClose={() => {
            setPending(null);
            mutation.reset();
          }}
          onConfirmer={async () => {
            const target: Target =
              pending.kind === "ids"
                ? { ids: changed.map((m) => m.id) }
                : { filters: pending.filters, expected: pending.preview.affected };
            try {
              await mutation.mutateAsync({ action: pending.action, target });
            } catch (error) {
              if (
                pending.kind === "ids" ||
                !(error instanceof ErreurApi) ||
                error.status !== 409 ||
                error.details?.reason !== "count_mismatch"
              ) {
                throw error;
              }
              // The list changed since the preview: re-ask it, and make the admin confirm the
              // new number — resending the old one could only fail again. The dialog empties
              // the typed number itself when the expected one changes.
              const fresh = await fetchPreview(pending.filters, pending.action);
              openAll(pending.action, pending.filters, fresh, pending.preview.affected);
              return false;
            }
          }}
        />
      ) : null}
    </>
  );
}

/** The confirmation of one action. On one account: a plain confirmation; on several: the
 * strongest gate in the app — the admin types the number of accounts the action changes, so a
 * mis-click on « tout sélectionner » cannot go through on reflex. On the checked rows the
 * dialog does not state it (the bar and the list do); on « tous les éléments » it does, since
 * the bar counts the whole list, including those the action leaves aside. A status change
 * also says who is left as they are. */
function ActionConfirmation({
  pending,
  changed,
  unchanged,
  noun,
  groupName,
  onClose,
  onConfirmer,
}: {
  pending: Extract<Pending, { kind: "ids" | "all" }>;
  /** Ids mode: the checked members the action changes… */
  changed: Member[];
  /** …and how many it leaves as they are. */
  unchanged: number;
  noun: string;
  groupName: (code: string) => string;
  onClose: () => void;
  onConfirmer: ActionDialogue;
}) {
  const { action } = pending;
  const all = pending.kind === "all" ? pending : null;
  const count = all ? all.preview.affected : changed.length;
  const many = all !== null || count > 1;
  const w = WORDING[action];

  const titre = many ? `${w.bouton} plusieurs ${noun}s` : `${w.bouton} le ${noun}`;
  const cible = all ? (
    <>tous les {noun}s de la liste, sur toutes les pages</>
  ) : count > 1 ? (
    <>les {noun}s suivants</>
  ) : (
    <strong>{memberDisplayName(changed[0])}</strong>
  );
  return (
    <ConfirmDialog
      ouvert
      onOuvertChange={(ouvert) => {
        if (!ouvert) onClose();
      }}
      titre={titre}
      description={
        <>
          {action === "delete" ? `${w.bouton} définitivement` : w.bouton} {cible}&nbsp;?{" "}
          {w.consequence(many)}
        </>
      }
      saisie={
        many
          ? {
              attendu: String(count),
              // Le nombre écrit dans la consigne : pas à compter la sélection.
              libelle: `Pour confirmer, saisissez « ${count} », le nombre de ${noun}s à ${w.verbe}`,
              messageErreur: `Ce n'est pas le nombre de ${noun}s à ${w.verbe}.`,
              numerique: true,
            }
          : undefined
      }
      // Ids mode, several accounts: who exactly (« tous les éléments » summarizes instead).
      elements={!all && count > 1 ? changed.map((m) => memberDisplayName(m)) : undefined}
      libelleElements={`${noun}s à ${w.verbe}`}
      libelleConfirmer={action === "delete" && many ? "Supprimer définitivement" : w.bouton}
      destructif={action !== "enable"}
      onConfirmer={onConfirmer}
    >
      {all?.previousCount !== undefined ? (
        <p role="alert" className="text-sm font-medium text-destructive">
          Le nombre de comptes concernés a changé&nbsp;: {all.preview.affected} au lieu de{" "}
          {all.previousCount}. Vérifiez puis confirmez à nouveau.
        </p>
      ) : null}
      {all ? (
        <AllMatchingSummary
          preview={all.preview}
          filters={all.filters}
          action={action}
          noun={noun}
          groupName={groupName}
        />
      ) : unchanged > 0 ? (
        <p className="text-sm text-muted-foreground">{unchangedNote(action, unchanged)}</p>
      ) : null}
    </ConfirmDialog>
  );
}

/** What « tous les éléments » covers: the filters, how many accounts they match, who is left
 * as they are, and who the server sets aside — so the admin knows exactly what changes. A
 * delete keeps its result untold: the admin types it. */
function AllMatchingSummary({
  preview,
  filters,
  action,
  noun,
  groupName,
}: {
  preview: MemberMatchingPreview;
  filters: MemberBulkFilters;
  action: MemberBulkAction;
  noun: string;
  groupName: (code: string) => string;
}) {
  const w = WORDING[action];
  const criteria = [
    filters.status
      ? `statut « ${MEMBER_STATUS_LABELS[filters.status]} »`
      : null,
    filters.group ? `groupe « ${groupName(filters.group)} »` : null,
    filters.search ? `recherche « ${filters.search} »` : null,
  ].filter(Boolean);
  const excluded = [
    preview.excluded_self ? "votre propre compte" : null,
    preview.excluded_protected > 0
      ? `${preview.excluded_protected} ${
          preview.excluded_protected > 1 ? "comptes protégés" : "compte protégé"
        } (superadministrateurs ou détenteurs de la permission critique), que seule la permission critique permet de ${w.verbe}`
      : null,
  ].filter(Boolean);
  const unchanged =
    preview.matched -
    preview.affected -
    (preview.excluded_self ? 1 : 0) -
    preview.excluded_protected;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        {preview.matched} {preview.matched > 1 ? `${noun}s correspondent` : `${noun} correspond`}{" "}
        {criteria.length > 0
          ? `aux filtres : ${criteria.join(", ")}.`
          : "à la liste (aucun filtre)."}
      </p>
      {unchanged > 0 ? <p>{unchangedNote(action, unchanged)}</p> : null}
      {excluded.length > 0 ? (
        <p>
          Exclus, ils ne seront pas {w.participe}s&nbsp;: {excluded.join(" ; ")}.
        </p>
      ) : null}
      {preview.affected > 0 ? (
        <p className="font-medium">
          {preview.affected > 1
            ? `${preview.affected} ${noun}s seront ${w.participe}s.`
            : `1 ${noun} sera ${w.participe}.`}
        </p>
      ) : null}
      <p className="text-muted-foreground">
        Si la liste change d'ici la confirmation, rien n'est {action === "delete" ? "supprimé" : "modifié"}.
      </p>
    </div>
  );
}
