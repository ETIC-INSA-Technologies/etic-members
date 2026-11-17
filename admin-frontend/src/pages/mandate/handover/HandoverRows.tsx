import { memo } from "react";
import type { ReactNode } from "react";
import {
  Badge,
  DataTableCellLink,
  ExplainedBadge,
  SegmentedControl,
  Select,
  SelectTrigger,
  SelectValue,
  StatusBadge,
  TableCell,
  TableRow,
  TooltipButton,
  EmptyValue,
} from "@etic-insa/ui";
import { Trash2Icon, XIcon } from "lucide-react";
import { BoardBadge, MemberStatusBadge } from "../../../components/MemberBadges";
import { MemberSearchSelect } from "../../../components/MemberSearchSelect";
import { PositionSearchSelect } from "../../../components/PositionSearchSelect";
import { MemberStatusSelectContent } from "../../../components/MemberStatusSelectContent";
import { MEMBER_STATUS_LABELS } from "../../../types/api";
import type {
  ExistingFutureMandate,
  HandoverDecisionKind,
  HandoverRow,
  Member,
  MemberStatus,
  Position,
} from "../../../types/api";
import { personDisplayName } from "../../../utils/memberName";
import { DECISION_OPTIONS, ROW_TINT, poleLabelOf } from "./handoverModel";
import type { AdditionRow, RowDecision, RowState } from "./handoverModel";

/** Séparation nette entre le mandat actuel (lecture seule) et le mandat suivant. */
export const SPLIT_CLASS = "border-l-2";

/** Placeholder d'une cellule sans valeur. */
function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

/** Statut prévu d'une ligne : actif, alumni, désactivé. */
function PlannedStatusSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: MemberStatus;
  onChange: (status: MemberStatus) => void;
}) {
  return (
    <Select
      items={MEMBER_STATUS_LABELS}
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as MemberStatus);
      }}
    >
      <SelectTrigger size="sm" aria-label={label} className="min-w-32">
        <SelectValue />
      </SelectTrigger>
      <MemberStatusSelectContent />
    </Select>
  );
}

/** Les colonnes « mandat actuel ». `row === null` : ligne ajoutée — elle n'a pas de mandat. */
function RefCells({
  row,
  columns,
  poleNameByCode,
}: {
  row: HandoverRow | null;
  columns: string[];
  poleNameByCode: Map<string, string>;
}) {
  return (
    <>
      {columns.map((key) => {
        if (row === null) {
          return (
            <TableCell key={key}>
              {key === "position" ? <Muted>Aucun mandat</Muted> : <EmptyValue />}
            </TableCell>
          );
        }
        switch (key) {
          case "position":
            return <TableCell key={key}>{row.position}</TableCell>;
          case "pole":
            return <TableCell key={key}>{poleLabelOf(poleNameByCode, row.pole)}</TableCell>;
          case "member_status":
            return (
              <TableCell key={key}>
                <MemberStatusBadge status={row.member_status} />
              </TableCell>
            );
          case "email":
            return <TableCell key={key}>{row.email}</TableCell>;
          case "category":
            return (
              <TableCell key={key}>
                <BoardBadge isBoard={row.is_board} />
              </TableCell>
            );
          default:
            return <TableCell key={key} />;
        }
      })}
    </>
  );
}

/**
 * Une ligne du tableau de passation.
 *
 * Mémoïsée pour la même raison que `ImportRow` de l'import de membres, où la mesure est
 * documentée : sans cela, changer une seule décision re-rendait toute la table — et avec elle
 * un `SegmentedControl` et un `PositionSearchSelect` par ligne, soit ce que la page a de plus
 * cher à rendre.
 *
 * D'où la contrainte sur les props : chacune est soit une primitive, soit une valeur d'identité
 * stable — `row` (venu du contexte, jamais recréé), `decision` (seule celle de la ligne modifiée
 * devient un nouvel objet), les Map mémoïsées, `refColumns` mémoïsé, et les gestionnaires
 * `useCallback`. Ajoutez une prop reconstruite à chaque rendu — un objet littéral, une flèche
 * en ligne — et la mémoïsation cesse silencieusement de servir à quelque chose.
 */
export const HandoverRowLine = memo(function HandoverRowLine({
  row,
  decision,
  state,
  existing,
  nextYear,
  refColumns,
  showFuturePole,
  poleNameByCode,
  positionById,
  onDecision,
  onPosition,
  onStatus,
}: {
  row: HandoverRow;
  decision: RowDecision;
  state: RowState;
  existing: ExistingFutureMandate | undefined;
  nextYear: string;
  refColumns: string[];
  showFuturePole: boolean;
  poleNameByCode: Map<string, string>;
  positionById: Map<string, Position>;
  onDecision: (mandateId: string, memberId: string, kind: HandoverDecisionKind) => void;
  onPosition: (mandateId: string, positionId: string) => void;
  onStatus: (mandateId: string, status: MemberStatus) => void;
}) {
  const d = decision;
  // Un mandat n'est jamais tenu par un compte fonctionnel : le nom de la personne, ou son e-mail.
  const label = personDisplayName(row);
  const targetPositionId =
    d.decision === "keep" ? row.position_id : d.decision === "change" ? d.position_id : null;
  const targetPosition = targetPositionId ? positionById.get(targetPositionId) : undefined;

  return (
    <TableRow className={ROW_TINT[state]}>
      <TableCell>
        <DataTableCellLink href={`/members/${row.member_id}`}>{label}</DataTableCellLink>
      </TableCell>
      <RefCells row={row} columns={refColumns} poleNameByCode={poleNameByCode} />
      <TableCell className={SPLIT_CLASS}>
        <SegmentedControl<HandoverDecisionKind>
          aria-label={`Décision pour ${label}`}
          size="sm"
          valeur={d.decision}
          options={DECISION_OPTIONS}
          onValeurChange={(kind) => onDecision(row.mandate_id, row.member_id, kind)}
        />
      </TableCell>
      <TableCell>
        {d.decision === "change" ? (
          <PositionSearchSelect
            // Une cellule de tableau qui défile ne lui laisse sinon que la place de la loupe.
            className="min-w-52"
            id={`position-${row.mandate_id}`}
            aria-label={`Futur poste de ${label}`}
            value={d.position_id ?? ""}
            onChange={(id) => onPosition(row.mandate_id, id)}
          />
        ) : d.decision === "keep" ? (
          <span>{row.position}</span>
        ) : d.decision === "leave" ? (
          <Muted>Aucun mandat</Muted>
        ) : (
          <EmptyValue />
        )}
        {existing && d.decision && d.decision !== "leave" ? (
          <div className="mt-1">
            <ExplainedBadge
              explication={`Un mandat ${nextYear} existe déjà pour cette personne (${existing.position}).`}
            >
              <StatusBadge ton={existing.position_id === targetPositionId ? "neutral" : "warning"}>
                {existing.position_id === targetPositionId
                  ? "Déjà créé"
                  : `Existant : ${existing.position}`}
              </StatusBadge>
            </ExplainedBadge>
          </div>
        ) : null}
        {existing && d.decision === "leave" ? (
          <div className="mt-1">
            <ExplainedBadge
              explication={`Un mandat ${nextYear} existe déjà (${existing.position}) : supprimez-le depuis la page Mandats ou changez la décision.`}
            >
              <StatusBadge ton="destructive">Conflit : mandat {nextYear} existant</StatusBadge>
            </ExplainedBadge>
          </div>
        ) : null}
      </TableCell>
      {showFuturePole ? (
        <TableCell>
          {d.decision === "leave" ? (
            <EmptyValue />
          ) : (
            poleLabelOf(
              poleNameByCode,
              targetPosition?.pole ?? (d.decision === "keep" ? row.pole : null),
            )
          )}
        </TableCell>
      ) : null}
      <TableCell>
        {d.decision ? (
          <PlannedStatusSelect
            label={`Statut prévu de ${label}`}
            value={d.planned_status ?? "active"}
            onChange={(status) => onStatus(row.mandate_id, status)}
          />
        ) : (
          <EmptyValue />
        )}
      </TableCell>
    </TableRow>
  );
});

/** Une ligne « futur mandat ajouté ». Mémoïsée pour les mêmes raisons (cf. HandoverRowLine). */
export const AdditionRowLine = memo(function AdditionRowLine({
  addition,
  state,
  duplicate,
  existing,
  refColumns,
  showFuturePole,
  poleNameByCode,
  positionById,
  onPatch,
  onRemove,
}: {
  addition: AdditionRow;
  state: RowState;
  duplicate: boolean;
  existing: ExistingFutureMandate | undefined;
  refColumns: string[];
  showFuturePole: boolean;
  poleNameByCode: Map<string, string>;
  positionById: Map<string, Position>;
  onPatch: (key: string, patch: Partial<AdditionRow>) => void;
  onRemove: (key: string) => void;
}) {
  const position = addition.position_id ? positionById.get(addition.position_id) : undefined;

  return (
    <TableRow className={ROW_TINT[state]}>
      <TableCell>
        {addition.member_id ? (
          <span className="inline-flex items-center gap-1">
            <DataTableCellLink href={`/members/${addition.member_id}`}>
              {addition.member_label}
            </DataTableCellLink>
            <TooltipButton
              variant="ghost"
              size="icon-sm"
              infobulle="Changer de membre"
              onClick={() => onPatch(addition.key, { member_id: null, member_label: null })}
            >
              <XIcon />
            </TooltipButton>
          </span>
        ) : (
          <MemberSearchSelect
            // Une cellule de tableau qui défile ne lui laisse sinon que la place de la loupe.
            className="min-w-52"
            id={`addition-member-${addition.key}`}
            aria-label="Membre du futur mandat"
            value={null}
            onChange={(member: Member | null) =>
              member
                ? onPatch(addition.key, {
                    member_id: member.id,
                    member_label: personDisplayName({
                      first_name: member.first_name,
                      last_name: member.last_name,
                      email: member.email,
                    }),
                  })
                : undefined
            }
          />
        )}
        {duplicate ? (
          <div className="mt-1">
            <StatusBadge ton="destructive">Déjà présent dans la liste</StatusBadge>
          </div>
        ) : null}
      </TableCell>
      <RefCells row={null} columns={refColumns} poleNameByCode={poleNameByCode} />
      {/* An added line has no decision to take — it is always "Nouveau" — so the only thing
          left to do with it is drop it. The table is a form, not an entity list: "Supprimer"
          removes an unsubmitted draft row from local state (no confirmation, nothing is lost
          on the server), which is why it sits here rather than in a trailing actions cell that
          every reference row would carry empty. */}
      <TableCell className={SPLIT_CLASS}>
        <span className="inline-flex items-center gap-2">
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            destructif
            infobulle="Supprimer cette ligne"
            onClick={() => onRemove(addition.key)}
          >
            <Trash2Icon />
          </TooltipButton>
          <Badge>Nouveau</Badge>
        </span>
      </TableCell>
      <TableCell>
        <PositionSearchSelect
          // Une cellule de tableau qui défile ne lui laisse sinon que la place de la loupe.
          className="min-w-52"
          id={`addition-position-${addition.key}`}
          aria-label="Poste du futur mandat"
          value={addition.position_id ?? ""}
          onChange={(id) => onPatch(addition.key, { position_id: id || null })}
        />
        {existing ? (
          <div className="mt-1">
            <StatusBadge
              ton={existing.position_id === addition.position_id ? "neutral" : "warning"}
            >
              {existing.position_id === addition.position_id
                ? "Déjà créé"
                : `Existant : ${existing.position}`}
            </StatusBadge>
          </div>
        ) : null}
      </TableCell>
      {showFuturePole ? (
        <TableCell>{poleLabelOf(poleNameByCode, position?.pole ?? null)}</TableCell>
      ) : null}
      <TableCell>
        <PlannedStatusSelect
          label="Statut prévu"
          value={addition.planned_status}
          onChange={(status) => onPatch(addition.key, { planned_status: status })}
        />
      </TableCell>
    </TableRow>
  );
});
