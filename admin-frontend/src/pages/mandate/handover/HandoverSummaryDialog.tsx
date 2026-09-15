import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { ErrorBanner } from "../../../components/ErrorBanner";
import { Badge } from "../../../components/Badge";
import { ArrowRightIcon } from "../../../components/Icons";
import type { HandoverPlanItem, HandoverPreviewResponse, MemberStatus } from "../../../types/api";

const STATUS_LABEL: Record<MemberStatus, string> = {
  active: "Actif",
  alumni: "Alumni",
  disabled: "Désactivé",
};

function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function StatusArrow({ item }: { item: HandoverPlanItem }) {
  if (!item.status_scheduled) return <span className="text-muted">{STATUS_LABEL[item.status_to]}</span>;
  return (
    <span>
      {STATUS_LABEL[item.status_from]} <ArrowRightIcon size={12} className="text-icon" /> <strong>{STATUS_LABEL[item.status_to]}</strong>
    </span>
  );
}

function Section({
  title,
  items,
  detail,
}: {
  title: string;
  items: HandoverPlanItem[];
  detail: (item: HandoverPlanItem) => React.ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className="handover-summary-section">
      <h3>
        {title} <Badge>{items.length}</Badge>
      </h3>
      <ul>
        {items.map((item) => (
          <li key={item.member_id}>
            <strong>{item.member_label}</strong> — {detail(item)}
          </li>
        ))}
      </ul>
    </div>
  );
}

interface HandoverSummaryDialogProps {
  plan: HandoverPreviewResponse;
  busy: boolean;
  error: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Pre-commit recap: what will be created/kept/retargeted, who leaves with which status,
 * and every conflict blocking the save. The confirm button stays disabled while the plan
 * carries a blocking error — the commit endpoint would refuse it anyway (409).
 */
export function HandoverSummaryDialog({
  plan,
  busy,
  error,
  onConfirm,
  onCancel,
}: HandoverSummaryDialogProps) {
  const invalid = plan.items.filter((i) => i.errors.length > 0);
  const valid = plan.items.filter((i) => i.errors.length === 0);
  const kept = valid.filter((i) => i.kind === "keep");
  const changed = valid.filter((i) => i.kind === "change");
  const added = valid.filter((i) => i.kind === "new");
  const leavingAlumni = valid.filter((i) => i.kind === "leave" && i.status_to === "alumni");
  const leavingOther = valid.filter((i) => i.kind === "leave" && i.status_to !== "alumni");

  return (
    <Modal
      title={`Récapitulatif de la passation — ${plan.target_year}`}
      className="modal-lg"
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel} disabled={busy}>
            Revenir à la préparation
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            disabled={busy || !plan.can_commit}
            title={
              plan.can_commit
                ? undefined
                : "Corrigez les erreurs bloquantes avant d'enregistrer."
            }
          >
            {busy ? "Enregistrement…" : "Confirmer et enregistrer"}
          </Button>
        </>
      }
    >
      {error ? <ErrorBanner error={error} /> : null}

      {plan.counts.to_disable + plan.counts.to_alumni > 0 ? (
        <div className="handover-warning">
          <strong>Attention :</strong> le {formatDate(plan.apply_on)},{" "}
          {plan.counts.to_disable > 0 ? (
            <>
              <strong>{plan.counts.to_disable}</strong> personne(s) seront désactivées — leur
              accès à l'authentification sera révoqué à cette date
              {plan.counts.to_alumni > 0 ? " — et " : ". "}
            </>
          ) : null}
          {plan.counts.to_alumni > 0 ? (
            <>
              <strong>{plan.counts.to_alumni}</strong> personne(s) recevront le statut alumni — ce
              statut ne révoque pas l'accès : elles pourront toujours se connecter, et
              conserveront les groupes qui leur ont été attribués directement (leurs droits liés
              au mandat, eux, expirent avec l'année).{" "}
            </>
          ) : null}
          Les statuts ne seront appliqués qu'à la date du changement de mandat, pas à
          l'enregistrement.
        </div>
      ) : (
        <p className="text-muted">
          Aucun changement de statut : les statuts prévus correspondent aux statuts actuels.
        </p>
      )}

      {plan.errors.length > 0 || invalid.length > 0 ? (
        <div className="handover-summary-section handover-summary-errors">
          <h3>
            Conflits et erreurs bloquantes{" "}
            <Badge variant="danger">{plan.errors.length + invalid.length}</Badge>
          </h3>
          <ul>
            {plan.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
            {invalid.map((item) => (
              <li key={item.member_id}>
                <strong>{item.member_label}</strong> — {item.errors.join(" ")}
              </li>
            ))}
          </ul>
          <p className="text-muted">Ces lignes ne peuvent pas être enregistrées en l'état.</p>
        </div>
      ) : null}

      <Section
        title="Mandats conservés"
        items={kept}
        detail={(i) => (
          <>
            {i.position}
            {i.action === "skip" ? <span className="text-muted"> (mandat déjà créé)</span> : null}{" "}
            · <StatusArrow item={i} />
          </>
        )}
      />
      <Section
        title="Changements de poste"
        items={changed}
        detail={(i) => (
          <>
            {i.current_position} <ArrowRightIcon size={12} className="text-icon" /> <strong>{i.position}</strong>
            {i.action === "update" ? (
              <span className="text-muted"> (mandat existant retargeté)</span>
            ) : null}{" "}
            · <StatusArrow item={i} />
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
              <span className="text-muted"> (remplace le mandat déjà créé)</span>
            ) : i.action === "skip" ? (
              <span className="text-muted"> (mandat déjà créé)</span>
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
    </Modal>
  );
}
