import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "react-router-dom";
import { ApiError } from "../api/client";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ErrorBanner } from "../components/ErrorBanner";
import { Modal } from "../components/Modal";
import { useDraftAutosave } from "./useDraftAutosave";
import type { DraftAutosave } from "./useDraftAutosave";
import { DRAFT_COMPLETED, DRAFT_CONFLICT } from "../types/api";
import type { DraftConflictDetails } from "../types/api";

/**
 * La machinerie « brouillon serveur » des deux utilitaires en masse (import CSV, passation).
 *
 * Elle était dupliquée quasi à l'identique dans les deux pages — mêmes états, mêmes mutations,
 * mêmes commentaires, et donc **les mêmes bugs deux fois**. Elle vit ici une bonne fois :
 *
 * - reprise ou départ de zéro à l'ouverture (`resumePrompt`, `resume`, `restart`) ;
 * - autosauvegarde sérialisée et versionnée ({@link useDraftAutosave}) ;
 * - sortie de l'utilitaire qui attend l'écriture (`quit`), commit qui attend l'écriture
 *   (`flushBeforeCommit`), et **toute autre navigation** retenue le temps de l'écrire
 *   (`useBlocker`) — le bouton « Quitter » n'est pas le seul chemin hors de la page ;
 * - conflit d'écriture : le brouillon est **partagé**, deux admins peuvent le modifier en même
 *   temps. Le serveur refuse (409) une écriture fondée sur une version périmée plutôt que de
 *   laisser l'un écraser l'autre en silence ; c'est ici qu'on le dit à l'admin et qu'on lui
 *   laisse le choix (recharger, ou écraser en connaissance de cause).
 *
 * La page garde ce qui lui est propre : la forme du payload, la reprise dans son état local,
 * et le libellé de ses dialogues.
 */

/** Le minimum que la page doit connaître d'un brouillon pour que le hook fasse son travail. */
export interface DraftLike {
  version: number;
  completed_at: string | null;
  updated_by_label: string | null;
}

export interface DraftUtility<TDraft> {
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
  autosave: DraftAutosave;
  /** Bandeau d'échec d'autosauvegarde + dialogue de conflit. À rendre dans la page. */
  banners: ReactNode;
}

export interface DraftUtilityOptions<TDraft extends DraftLike, TPayload> {
  draftQuery: UseQueryResult<{ draft: TDraft | null }>;
  /** Les autres dépendances de la page sont chargées (le contexte de passation, p. ex.). */
  ready?: boolean;
  /** L'état à stocker, ou `null` tant qu'il n'y a rien qui vaille la peine d'être stocké. */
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
}: DraftUtilityOptions<TDraft, TPayload>): DraftUtility<TDraft> {
  const navigate = useNavigate();
  const [initialized, setInitialized] = useState(false);
  const [resumePrompt, setResumePrompt] = useState<TDraft | null>(null);
  const [conflict, setConflict] = useState<ApiError | null>(null);

  const autosave = useDraftAutosave<TPayload>({
    // Rien n'est écrit avant que l'admin ait tranché sur le brouillon existant : sans cela, la
    // page vide qu'il regarde encore écraserait le brouillon qu'on lui propose de reprendre.
    payload: initialized ? payload : null,
    // Le PUT renvoie le brouillon écrit : sa version est celle que la prochaine écriture doit
    // porter. Sans cela, la suivante repartirait avec une version périmée — 409 en boucle.
    save: async (value, version) => {
      const response = await save(value, version);
      return response.draft?.version ?? version + 1;
    },
  });

  // --- Ouverture : reprendre le brouillon stocké, ou démarrer à vide ----------------------
  const draftData = draftQuery.data;
  useEffect(() => {
    if (initialized || !ready || draftData === undefined) return;
    const draft = draftData.draft;
    if (draft) setResumePrompt(draft);
    else setInitialized(true);
  }, [initialized, ready, draftData]);

  const resume = useCallback(
    (draft: TDraft) => {
      applyDraft(draft);
      // On repart de la version lue : c'est elle que la première écriture présentera au serveur.
      autosave.setVersion(draft.version);
      // Ce qu'on vient de charger est bien ce que le serveur détient, mais le payload n'y sera
      // identique octet pour octet qu'une fois repassé par la page : on le laisse « sale »
      // plutôt que de revendiquer une sauvegarde qui n'en serait pas une.
      autosave.markUnsaved();
      setResumePrompt(null);
      setInitialized(true);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applyDraft],
  );

  // Bump après un DELETE : l'effet ci-dessous déclare *l'état remis à zéro* comme étant ce que
  // le serveur détient (c'est-à-dire rien). Il faut attendre un rendu pour cela — `markSaved`
  // fige le payload du rendu courant, qui est encore l'ancien au moment du `onSuccess`.
  const [resetCount, setResetCount] = useState(0);
  useEffect(() => {
    if (resetCount === 0) return;
    autosave.markSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetCount]);

  const restart = useMutation<void, unknown, void>({
    mutationFn: async () => {
      // Couper l'écriture débouncée d'abord : partie après le DELETE, elle recréerait le
      // brouillon qu'on est en train de supprimer.
      autosave.cancel();
      await remove();
    },
    onSuccess: () => {
      resetState();
      autosave.setVersion(0); // plus aucun brouillon côté serveur
      setResetCount((n) => n + 1); // page vide == serveur vide : plus rien à écrire
      setResumePrompt(null);
      setConflict(null);
      setInitialized(true);
    },
  });

  // Quitter l'utilitaire attend que le brouillon soit sur le serveur : les dernières frappes
  // peuvent encore être dans la fenêtre de debounce, et les perdre en silence est la seule
  // chose que le brouillon stocké existe pour empêcher. En cas d'échec le dialogue reste
  // ouvert avec l'erreur.
  const quit = useMutation<void, unknown, void>({
    mutationFn: () => autosave.flush(),
    onSuccess: () => navigate(exitTo),
  });

  // --- Toute autre sortie de la page ---------------------------------------------------------
  //
  // « Quitter » n'est pas le seul chemin : un lien de la barre latérale, le bouton « précédent »
  // du navigateur, un lien dans le tableau… démontent la page. Et au démontage, le nettoyage de
  // l'effet de debounce annule le timer en attente **sans rien écrire** : jusqu'à 1,2 s de
  // frappes disparaissaient en silence — sur les deux pages où l'admin passe une heure, et pour
  // lesquelles le brouillon serveur existe précisément.
  //
  // On retient donc la navigation, mais on ne *demande* rien : à la différence d'un formulaire
  // ordinaire, ici l'écriture est possible sans rien exiger de l'admin. On écrit, puis on laisse
  // passer — il ne voit rien, et son travail est sur le serveur. La confirmation est réservée au
  // seul cas où elle a un sens : l'écriture a échoué, et il faut prévenir avant de perdre.
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }) =>
        autosave.isDirty() && currentLocation.pathname !== nextLocation.pathname,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [autosave.isDirty],
    ),
  );
  const [blockedSaveFailed, setBlockedSaveFailed] = useState<unknown>(null);

  useEffect(() => {
    if (blocker.state !== "blocked") return;
    let abandoned = false;
    autosave
      .flush()
      .then(() => {
        if (!abandoned) blocker.proceed();
      })
      .catch((err: unknown) => {
        // On reste bloqué : l'admin décide en connaissance de cause (le dialogue ci-dessous).
        if (!abandoned) setBlockedSaveFailed(err);
      });
    return () => {
      abandoned = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.state]);

  // --- Conflit d'écriture (409) -------------------------------------------------------------
  const autosaveError = autosave.error;
  useEffect(() => {
    if (
      autosaveError instanceof ApiError &&
      (autosaveError.code === DRAFT_CONFLICT || autosaveError.code === DRAFT_COMPLETED)
    ) {
      setConflict(autosaveError);
    }
  }, [autosaveError]);

  /** Recharger : on adopte la version du serveur, en abandonnant nos modifications locales. */
  const reload = useMutation<TDraft | null, unknown, void>({
    mutationFn: async () => {
      autosave.cancel();
      const { data } = await draftQuery.refetch();
      return data?.draft ?? null;
    },
    onSuccess: (draft) => {
      if (draft) {
        applyDraft(draft);
        autosave.setVersion(draft.version);
      } else {
        resetState();
        autosave.setVersion(0);
      }
      autosave.markUnsaved();
      setConflict(null);
    },
  });

  /** Écraser : choix explicite de l'admin, jamais un défaut silencieux. */
  const overwrite = useMutation<void, unknown, void>({
    mutationFn: async () => {
      const details = conflict?.details as unknown as DraftConflictDetails | null;
      if (details && typeof details.current_version === "number") {
        autosave.setVersion(details.current_version);
      }
      await autosave.retry();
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
        <div className="alert alert-error" role="alert">
          <div>
            Le brouillon n'a pas pu être enregistré :{" "}
            {autosaveError instanceof Error ? autosaveError.message : String(autosaveError)} Vos
            modifications sont toujours à l'écran.
          </div>
          <Button size="sm" onClick={() => void autosave.retry()}>
            Réessayer
          </Button>
        </div>
      ) : null}

      {/* La navigation est retenue, l'écriture a échoué : c'est le seul cas où l'on demande.
          Un conflit, lui, a son propre dialogue — on ne les empile pas. */}
      {blocker.state === "blocked" && blockedSaveFailed !== null && conflict === null ? (
        <ConfirmDialog
          title="Brouillon non enregistré"
          confirmLabel="Quitter sans enregistrer"
          message={
            <>
              <p>
                Vos dernières modifications n'ont pas pu être enregistrées sur le serveur :{" "}
                {blockedSaveFailed instanceof Error
                  ? blockedSaveFailed.message
                  : String(blockedSaveFailed)}
              </p>
              <p>
                Si vous quittez la page maintenant, elles seront perdues. Restez ici pour
                réessayer — le brouillon déjà enregistré, lui, reste intact.
              </p>
            </>
          }
          onConfirm={() => {
            setBlockedSaveFailed(null);
            blocker.proceed?.();
          }}
          onCancel={() => {
            setBlockedSaveFailed(null);
            blocker.reset?.();
          }}
        />
      ) : null}

      {conflict ? (
        <Modal
          title={completedConflict ? "Brouillon déjà enregistré" : "Brouillon modifié ailleurs"}
          onClose={() => setConflict(null)}
          footer={
            completedConflict ? (
              <>
                <Button onClick={() => navigate(exitTo)} disabled={busy}>
                  Quitter
                </Button>
                <Button variant="primary" onClick={() => restart.mutate()} disabled={busy}>
                  {restartLabel}
                </Button>
              </>
            ) : (
              <>
                <Button onClick={() => reload.mutate()} disabled={busy}>
                  Recharger le brouillon
                </Button>
                <Button variant="danger" onClick={() => overwrite.mutate()} disabled={busy}>
                  Écraser avec ma version
                </Button>
              </>
            )
          }
        >
          {completedConflict ? (
            <p>
              Ce brouillon a été mené à son terme et enregistré entre-temps : il n'accepte plus de
              modification. Vous pouvez repartir de zéro.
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
                modifications non enregistrées sont perdues). <strong>Écraser</strong> enregistre
                votre version à la place de la sienne.
              </p>
            </>
          )}
          {reload.error ? <ErrorBanner error={reload.error} /> : null}
          {overwrite.error ? <ErrorBanner error={overwrite.error} /> : null}
          {restart.error ? <ErrorBanner error={restart.error} /> : null}
        </Modal>
      ) : null}
    </>
  );

  return {
    initialized,
    resumePrompt,
    resume,
    restart,
    quit,
    flushBeforeCommit: autosave.flush,
    markCommitted: autosave.markSaved,
    autosave,
    banners,
  };
}
