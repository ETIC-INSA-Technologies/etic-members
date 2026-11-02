import type { ReactNode } from "react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  ConfirmDialog,
  accorde,
  formaterDate,
} from "@etic-insa/ui";
import { ArrowRightIcon } from "lucide-react";
import { MEMBER_STATUS_LABELS } from "../../../types/api";
import type { HandoverPlanItem, HandoverPreviewResponse } from "../../../types/api";

function Arrow() {
  return <ArrowRightIcon aria-hidden className="inline size-3 text-muted-foreground" />;
}

/** Précision discrète après un poste : « (mandat déjà créé) »… */
function Note({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground"> {children}</span>;
}

function StatusArrow({ item }: { item: HandoverPlanItem }) {
  if (!item.status_scheduled) {
    return <span className="text-muted-foreground">{MEMBER_STATUS_LABELS[item.status_to]}</span>;
  }
  return (
    <span>
      {MEMBER_STATUS_LABELS[item.status_from]} <Arrow />{" "}
      <strong>{MEMBER_STATUS_LABELS[item.status_to]}</strong>
    </span>
  );
}

function SectionTitle({ children, count }: { children: ReactNode; count: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 text-sm font-semibold">
      {children} {count}
    </h3>
  );
}

const LIST_CLASS = "list-disc space-y-0.5 pl-5";

function Section({
  title,
  items,
  detail,
}: {
  title: string;
  items: HandoverPlanItem[];
  detail: (item: HandoverPlanItem) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <section className="space-y-1.5">
      <SectionTitle count={<Badge variant="secondary">{items.length}</Badge>}>{title}</SectionTitle>
      <ul className={LIST_CLASS}>
        {items.map((item) => (
          <li key={item.member_id}>
            <strong>{item.member_label}</strong> — {detail(item)}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface HandoverSummaryDialogProps {
  plan: HandoverPreviewResponse;
  /** L'enregistrement : le dialogue l'attend (impossible à fermer d'ici là) et affiche son échec. */
  onConfirm: () => Promise<unknown>;
  onCancel: () => void;
}

/**
 * Pre-commit recap: what will be created/kept/retargeted, who leaves with which status,
 * and every conflict blocking the save. The confirm button stays locked while the plan
 * carries a blocking error — the commit endpoint would refuse it anyway (409).
 */
export function HandoverSummaryDialog({ plan, onConfirm, onCancel }: HandoverSummaryDialogProps) {
  const invalid = plan.items.filter((i) => i.errors.length > 0);
  const valid = plan.items.filter((i) => i.errors.length === 0);
  const kept = valid.filter((i) => i.kind === "keep");
  const changed = valid.filter((i) => i.kind === "change");
  const added = valid.filter((i) => i.kind === "new");
  const leavingAlumni = valid.filter((i) => i.kind === "leave" && i.status_to === "alumni");
  const leavingOther = valid.filter((i) => i.kind === "leave" && i.status_to !== "alumni");

  return (
    // Pendant l'enregistrement, la fenêtre ne se ferme pas : l'issue doit s'y lire (ConfirmDialog).
    <ConfirmDialog
      ouvert
      onAnnuler={onCancel}
      taille="lg"
      titre={`Récapitulatif de la passation — ${plan.target_year}`}
      description={`Mandats et statuts prévus au ${formaterDate(plan.apply_on)}, à vérifier avant d'enregistrer.`}
      destructif={false}
      libelleConfirmer="Confirmer et enregistrer"
      libelleAnnuler="Revenir à la préparation"
      verrou={
        plan.can_commit ? undefined : "Corrigez les erreurs bloquantes avant d'enregistrer."
      }
      onConfirmer={onConfirm}
    >
      {plan.counts.to_disable + plan.counts.to_alumni > 0 ? (
        <Alert variant="warning">
          <AlertDescription>
            <strong>Attention :</strong> le {formaterDate(plan.apply_on)},{" "}
            {plan.counts.to_disable > 0 ? (
              <>
                <strong>{plan.counts.to_disable}</strong> {accorde(plan.counts.to_disable, "personne")}{" "}
                {plan.counts.to_disable > 1
                  ? "seront désactivées — leur accès"
                  : "sera désactivée — son accès"}{" "}
                à l'authentification sera révoqué à cette date
                {plan.counts.to_alumni > 0 ? " — et " : ". "}
              </>
            ) : null}
            {plan.counts.to_alumni > 0 ? (
              <>
                <strong>{plan.counts.to_alumni}</strong> {accorde(plan.counts.to_alumni, "personne")}{" "}
                {plan.counts.to_alumni > 1
                  ? "recevront le statut alumni — ce statut ne révoque pas l'accès : elles pourront " +
                    "toujours se connecter, et conserveront les groupes qui leur ont été attribués " +
                    "directement (leurs droits liés au mandat, eux, expirent avec l'année)."
                  : "recevra le statut alumni — ce statut ne révoque pas l'accès : elle pourra " +
                    "toujours se connecter, et conservera les groupes qui lui ont été attribués " +
                    "directement (ses droits liés au mandat, eux, expirent avec l'année)."}{" "}
              </>
            ) : null}
            Les statuts ne seront appliqués qu'à la date du changement de mandat, pas à
            l'enregistrement.
          </AlertDescription>
        </Alert>
      ) : (
        <p className="text-muted-foreground">
          Aucun changement de statut : les statuts prévus correspondent aux statuts actuels.
        </p>
      )}

      {plan.errors.length > 0 || invalid.length > 0 ? (
        <Alert variant="destructive">
          <AlertTitle>
            <SectionTitle
              count={<Badge variant="destructive">{plan.errors.length + invalid.length}</Badge>}
            >
              Conflits et erreurs bloquantes
            </SectionTitle>
          </AlertTitle>
          <AlertDescription className="space-y-1.5 text-foreground">
            <ul className={LIST_CLASS}>
              {plan.errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
              {invalid.map((item) => (
                <li key={item.member_id}>
                  <strong>{item.member_label}</strong> — {item.errors.join(" ")}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              Ces lignes ne peuvent pas être enregistrées en l'état.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      <Section
        title="Mandats conservés"
        items={kept}
        detail={(i) => (
          <>
            {i.position}
            {i.action === "skip" ? <Note>(mandat déjà créé)</Note> : null} ·{" "}
            <StatusArrow item={i} />
          </>
        )}
      />
      <Section
        title="Changements de poste"
        items={changed}
        detail={(i) => (
          <>
            {i.current_position} <Arrow /> <strong>{i.position}</strong>
            {i.action === "update" ? <Note>(mandat existant retargeté)</Note> : null} ·{" "}
            <StatusArrow item={i} />
          </>
        )}
      />
      <Section
        title="Nouveaux mandats"
        items={added}
        detail={(i) => (
          <>
            <strong>{i.position}</strong>
            {i.action === "update" ? (
              <Note>(remplace le mandat déjà créé)</Note>
            ) : i.action === "skip" ? (
              <Note>(mandat déjà créé)</Note>
            ) : null}{" "}
            · <StatusArrow item={i} />
          </>
        )}
      />
      <Section
        title="Départs — futur statut alumni"
        items={leavingAlumni}
        detail={(i) => <StatusArrow item={i} />}
      />
      <Section
        title="Départs — autres statuts"
        items={leavingOther}
        detail={(i) => <StatusArrow item={i} />}
      />
    </ConfirmDialog>
  );
}
