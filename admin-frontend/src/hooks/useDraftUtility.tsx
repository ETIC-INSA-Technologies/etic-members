import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "react-router-dom";
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ErrorBanner,
  useDraftAutosave,
} from "@etic-insa/ui";
import type { DraftAutosave } from "@etic-insa/ui";
import { ErreurApi } from "@etic-insa/auth";
import { DRAFT_COMPLETED, DRAFT_CONFLICT } from "../types/api";
import type { DraftConflictDetails } from "../types/api";

/**
 * La machinerie « brouillon serveur » commune aux deux utilitaires en masse (import CSV,
 * passation) : reprise ou départ de zéro à l'ouverture, autosauvegarde sérialisée et versionnée
 * ({@link useDraftAutosave}), sortie qui attend l'écriture (`quit`, `flushBeforeCommit`, et toute
 * autre navigation via `useBlocker` — « Quitter » n'est pas le seul chemin hors de la page), et
 * conflit d'écriture (409 sur version périmée : le brouillon est partagé, l'admin choisit entre
 * recharger et écraser).
 *
 * La page garde ce qui lui est propre : la forme du payload, la reprise dans son état local, et
 * le libellé de ses dialogues.
 */

/**
 * Au-delà de quoi le reçu d'un processus terminé ne s'affiche plus à l'ouverture.
 *
 * Un brouillon mené à son terme n'a plus rien à reprendre : il ne reste qu'un reçu (« cet
 * import a été enregistré le … par … »). Utile le lendemain, il n'est plus qu'une confirmation
 * à cliquer un mois après — pour tout le monde, puisque le brouillon est unique et partagé. Le
 * reçu se périme donc, et le journal garde la trace de l'opération, lui, pour toujours.
 */
const COMPLETED_RECEIPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Un brouillon terminé dont le reçu ne vaut plus la peine d'être montré. */
function isExpiredReceipt(draft: DraftLike): boolean {
  if (draft.completed_at === null) return false;
  // L'âge du reçu est celui de l'opération, pas de la dernière frappe : `updated_at` est
  // l'horodatage de l'autosauvegarde, en retard sur le commit.
  const completedAt = new Date(draft.completed_at).getTime();
  if (Number.isNaN(completedAt)) return false;
  return Date.now() - completedAt > COMPLETED_RECEIPT_MAX_AGE_MS;
}

/** Le minimum que la page doit connaître d'un brouillon pour que le hook fasse son travail. */
export interface DraftLike {
  version: number;
  completed_at: string | null;
  updated_by_label: string | null;
}

export interface DraftUtility<TDraft, TPayload> {
  /** L'admin a tranché (reprise, départ de zéro, ou aucun brouillon) : la page est utilisable. */
  initialized: boolean;
  /** Le brouillon trouvé à l'ouverture, tant qu'il n'a pas été tranché. */
  resumePrompt: TDraft | null;
  resume: (draft: TDraft) => void;
  /** DELETE du brouillon + remise à zéro de la page (« repartir de zéro », « annuler »). */
  restart: ReturnType<typeof useMutation<void, unknown, void, unknown>>;
  /** « Quitter » : écrit les dernières frappes, puis quitte. */
  quit: ReturnType<typeof useMutation<void, unknown, void, unknown>>;
  /** À appeler en tête du commit : le commit marque le brouillon *stocké* comme terminé. */
  flushBeforeCommit: () => Promise<void>;
  /** Le commit est passé : plus rien à sauvegarder. */
  markCommitted: () => void;
  autosave: DraftAutosave<TPayload>;
  /** Bandeau d'échec d'autosauvegarde + dialogue de conflit. À rendre dans la page. */
  banners: ReactNode;
}

export interface DraftUtilityOptions<TDraft extends DraftLike, TPayload> {
  draftQuery: UseQueryResult<{ draft: TDraft | null }>;
  /** Les autres dépendances de la page sont chargées (le contexte de passation, p. ex.). */
  ready?: boolean;
  /** L'état à stocker, ou `null` tant qu'il n'y a rien qui vaille la peine d'être stocké.
   *  Mémoïsé par la page : il n'est resérialisé que lorsqu'il change d'identité. */
  payload: TPayload | null;
  save: (payload: TPayload, version: number) => Promise<{ draft: TDraft | null }>;
  remove: () => Promise<unknown>;
  /** Recharge l'état local de la page depuis un brouillon. */
  applyDraft: (draft: TDraft) => void;
  /** Vide l'état local de la page. */
  resetState: () => void;
  /** Où « Quitter » emmène. */
  exitTo: string;
  /** Libellé du bouton qui repart de zéro sur un brouillon déjà commité. */
  restartLabel: string;
}

export function useDraftUtility<TDraft extends DraftLike, TPayload>({
  draftQuery,
  ready = true,
  payload,
  save,
  remove,
  applyDraft,
  resetState,
  exitTo,
  restartLabel,
}: DraftUtilityOptions<TDraft, TPayload>): DraftUtility<TDraft, TPayload> {
  const navigate = useNavigate();
  const [initialized, setInitialized] = useState(false);
  const [resumePrompt, setResumePrompt] = useState<TDraft | null>(null);
  const [conflict, setConflict] = useState<ErreurApi | null>(null);
  /** Une suppression de reçu périmé est en vol : l'effet ne doit pas en lancer une seconde. */
  const discarding = useRef(false);

  const autosave = useDraftAutosave<TPayload>({
    // Rien n'est écrit avant que l'admin ait tranché sur le brouillon existant : la page vide
    // écraserait sinon le brouillon qu'on lui propose de reprendre.
    contenu: initialized ? payload : null,
    // Le PUT renvoie le brouillon écrit : sa version est celle que la prochaine écriture doit
    // porter, sinon 409 en boucle.
    enregistrer: async (value, version) => {
      const response = await save(value, version);
      return response.draft?.version ?? version + 1;
    },
  });

  const draftData = draftQuery.data;
  useEffect(() => {
    if (initialized || !ready || draftData === undefined) return;
    const draft = draftData.draft;
    if (!draft) {
      setInitialized(true);
      return;
    }
    if (!isExpiredReceipt(draft)) {
      setResumePrompt(draft);
      return;
    }
    // Reçu périmé : la page s'ouvre sur sa page blanche et le brouillon part avec — c'est
    // exactement « repartir de zéro », sans rien à perdre (la charge utile d'un brouillon
    // terminé est déjà purgée) ni rien à décider, donc sans le demander. Supprimer n'est pas
    // annuler : le serveur ne journalise une annulation que sur une préparation en cours
    // (services/drafts.delete_single).
    //
    // Le garde-fou vaut pour le mode strict comme pour un rafraîchissement de la requête
    // pendant le DELETE : sans lui, l'effet repart et tire une seconde suppression.
    //
    // Si la suppression échoue, on retombe sur le dialogue : mieux vaut un reçu de trop qu'une
    // page qui ne s'ouvre jamais.
    if (discarding.current) return;
    discarding.current = true;
    restart.mutate(undefined, {
      onError: () => {
        discarding.current = false;
        setResumePrompt(draft);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialized, ready, draftData]);

  const resume = useCallback(
    (draft: TDraft) => {
      applyDraft(draft);
      // On repart de la version lue : c'est elle que la première écriture présentera au serveur.
      autosave.definirVersion(draft.version);
      // Le payload ne sera identique octet pour octet qu'une fois repassé par la page : on le
      // laisse « sale » plutôt que de revendiquer une sauvegarde qui n'en serait pas une.
      autosave.marquerNonEnregistre();
      setResumePrompt(null);
      setInitialized(true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applyDraft],
  );

  // Bump après un DELETE : déclare l'état remis à zéro comme ce que le serveur détient. Il faut
  // attendre un rendu pour cela — `marquerEnregistre()` prend le contenu du dernier rendu, encore
  // l'ancien au moment du `onSuccess`, et ce hook ne connaît pas le contenu vidé que la page
  // recalcule.
  const [resetCount, setResetCount] = useState(0);
  useEffect(() => {
    if (resetCount === 0) return;
    autosave.marquerEnregistre();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetCount]);

  const restart = useMutation<void, unknown, void>({
    mutationFn: async () => {
      // Couper l'écriture débouncée d'abord : sinon partie après le DELETE, elle recréerait
      // le brouillon qu'on est en train de supprimer.
      autosave.annuler();
      await remove();
    },
    onSuccess: () => {
      resetState();
      autosave.definirVersion(0); // plus aucun brouillon côté serveur
      setResetCount((n) => n + 1); // page vide == serveur vide : plus rien à écrire
      setResumePrompt(null);
      setConflict(null);
      setInitialized(true);
    },
  });

  // Quitter attend que le brouillon soit sur le serveur : les dernières frappes peuvent encore
  // être dans la fenêtre de debounce. En cas d'échec le dialogue reste ouvert avec l'erreur.
  const quit = useMutation<void, unknown, void>({
    mutationFn: () => autosave.enregistrerMaintenant(),
    onSuccess: () => navigate(exitTo),
  });

  // « Quitter » n'est pas le seul chemin hors de la page (barre latérale, bouton « précédent »,
  // lien du tableau…). L'écriture en attente part bien au démontage, mais sans que personne ne
  // sache si elle a abouti. On retient donc la navigation et on écrit en silence sans rien
  // demander à l'admin (son travail passe sur le serveur sans qu'il le voie) ; on ne confirme que
  // si l'écriture a échoué.
  const { nonEnregistre } = autosave;
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        nonEnregistre() && currentLocation.pathname !== nextLocation.pathname,
      [nonEnregistre],
    ),
  );
  const [blockedSaveFailed, setBlockedSaveFailed] = useState<unknown>(null);
  /** « Quitter sans enregistrer » a laissé partir la navigation : la fermeture du dialogue qui
   *  suit ne doit pas la réinitialiser. */
  const leavingUnsaved = useRef(false);

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    let abandoned = false;
    autosave
      .enregistrerMaintenant()
      .then(() => {
        if (!abandoned) blocker.proceed();
      })
      .catch((err: unknown) => {
        // On reste bloqué : l'admin décide (voir le dialogue ci-dessous).
        if (!abandoned) setBlockedSaveFailed(err);
      });
    return () => {
      abandoned = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.state]);

  const autosaveError = autosave.erreur;
  useEffect(() => {
    if (
      autosaveError instanceof ErreurApi &&
      (autosaveError.code === DRAFT_CONFLICT || autosaveError.code === DRAFT_COMPLETED)
    ) {
      setConflict(autosaveError);
    }
  }, [autosaveError]);

  /** Recharger : on adopte la version du serveur, en abandonnant nos modifications locales. */
  const reload = useMutation<TDraft | null, unknown, void>({
    mutationFn: async () => {
      autosave.annuler();
      const { data } = await draftQuery.refetch();
      return data?.draft ?? null;
    },
    onSuccess: (draft) => {
      if (draft) {
        applyDraft(draft);
        autosave.definirVersion(draft.version);
      } else {
        resetState();
        autosave.definirVersion(0);
      }
      autosave.marquerNonEnregistre();
      setConflict(null);
    },
  });

  /** Écraser : choix explicite de l'admin, jamais un défaut silencieux. */
  const overwrite = useMutation<void, unknown, void>({
    mutationFn: async () => {
      const details = conflict?.details as unknown as DraftConflictDetails | null;
      if (details && typeof details.current_version === "number") {
        autosave.definirVersion(details.current_version);
      }
      await autosave.reessayer();
    },
    onSuccess: () => setConflict(null),
  });

  const completedConflict = conflict?.code === DRAFT_COMPLETED;
  const conflictAuthor =
    (conflict?.details as unknown as DraftConflictDetails | null)?.updated_by_label ?? null;
  const busy = reload.isPending || overwrite.isPending || restart.isPending;

  // Un échec d'écriture qui n'est pas un conflit (réseau coupé, session expirée…) : on le dit,
  // discrètement mais on le dit. L'avaler, c'était laisser l'admin croire son travail à l'abri.
  const failed = autosaveError !== null && conflict === null;

  const banners = (
    <>
      {failed ? (
        <ErrorBanner
          erreur={autosaveError}
          titre={`Le brouillon n'a pas pu être enregistré : ${
            autosaveError instanceof Error ? autosaveError.message : String(autosaveError)
          }`}
          description="Vos modifications sont toujours à l'écran."
          // Le message suffit ici, comme avant : pas de détail technique replié.
          detail={null}
          onReessayer={() => void autosave.reessayer()}
        />
      ) : null}

      {/* La navigation est retenue, l'écriture a échoué : c'est le seul cas où l'on demande.
          Un conflit, lui, a son propre dialogue — on ne les empile pas. */}
      {blocker.state === "blocked" && blockedSaveFailed !== null && conflict === null ? (
        <ConfirmDialog
          ouvert
          titre="Brouillon non enregistré"
          libelleConfirmer="Quitter sans enregistrer"
          description={
            <>
              Vos dernières modifications n'ont pas pu être enregistrées sur le serveur :{" "}
              {blockedSaveFailed instanceof Error
                ? blockedSaveFailed.message
                : String(blockedSaveFailed)}
            </>
          }
          onConfirmer={() => {
            leavingUnsaved.current = true;
            setBlockedSaveFailed(null);
            blocker.proceed?.();
          }}
          onOuvertChange={(open) => {
            if (open) return;
            // Fermeture qui suit « Quitter sans enregistrer » : la navigation est déjà partie.
            if (leavingUnsaved.current) {
              leavingUnsaved.current = false;
              return;
            }
            setBlockedSaveFailed(null);
            blocker.reset?.();
          }}
        >
          <p className="text-sm text-muted-foreground">
            Si vous quittez la page maintenant, elles seront perdues. Restez ici pour réessayer —
            le brouillon déjà enregistré, lui, reste intact.
          </p>
        </ConfirmDialog>
      ) : null}

      {conflict ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setConflict(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {completedConflict ? "Brouillon déjà enregistré" : "Brouillon modifié ailleurs"}
              </DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-3 text-sm">
              {completedConflict ? (
                <p>
                  Ce brouillon a été mené à son terme et enregistré entre-temps : il n'accepte
                  plus de modification. Vous pouvez repartir de zéro.
                </p>
              ) : (
                <>
                  <p>
                    {conflictAuthor
                      ? `${conflictAuthor} a modifié ce brouillon depuis que vous l'avez ouvert.`
                      : "Quelqu'un d'autre a modifié ce brouillon depuis que vous l'avez ouvert."}{" "}
                    Le brouillon est partagé : vos modifications n'ont donc pas été enregistrées,
                    plutôt que d'écraser les siennes sans le dire.
                  </p>
                  <p>
                    <strong>Recharger</strong> remplace le tableau par la version du serveur (vos
                    modifications non enregistrées sont perdues). <strong>Écraser</strong>{" "}
                    enregistre votre version à la place de la sienne.
                  </p>
                </>
              )}
              <ErrorBanner erreur={reload.error ?? overwrite.error ?? restart.error} />
            </div>
            <DialogFooter>
              {completedConflict ? (
                <>
                  <Button variant="outline" onClick={() => navigate(exitTo)} disabled={busy}>
                    Quitter
                  </Button>
                  <Button onClick={() => restart.mutate()} disabled={busy}>
                    {restartLabel}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="outline" onClick={() => reload.mutate()} disabled={busy}>
                    Recharger le brouillon
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => overwrite.mutate()}
                    disabled={busy}
                  >
                    Écraser avec ma version
                  </Button>
                </>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );

  return {
    initialized,
    resumePrompt,
    resume,
    restart,
    quit,
    flushBeforeCommit: autosave.enregistrerMaintenant,
    markCommitted: () => autosave.marquerEnregistre(),
    autosave,
    banners,
  };
}
