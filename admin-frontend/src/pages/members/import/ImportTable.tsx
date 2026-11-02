import { memo } from "react";
import type { ReactNode, RefObject } from "react";
import {
  Badge,
  ButtonLink,
  Checkbox,
  DatePicker,
  ExplainedBadge,
  Input,
  RequiredMark,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Toggletip,
  Tooltip,
  TooltipButton,
  TooltipContent,
  TooltipTrigger,
  NO_AUTOFILL,
  cn,
  ecrireDateIso,
  lireDateIso,
} from "@etic-insa/ui";
import type { RowSelectionState } from "@etic-insa/ui";
import { ArrowRightIcon, InfoIcon, TrashIcon } from "lucide-react";
import { rowErrors } from "./validate";
import { displayValue, displayValueOrEmpty } from "./fieldValue";
import {
  POSITION_COLUMN_HELP,
  POSITION_COLUMN_LABEL,
  STATE_BADGE_LABEL,
  STATE_LABEL,
} from "./model";
import type { ImportColumn, PositionGroup, RowState } from "./model";
import type {
  MemberImportFieldSpec,
  MemberImportMode,
  MemberImportRowIn,
  MemberImportRowOut,
} from "../../../types/api";

const BADGE_VARIANT: Record<RowState, "success" | "default" | "warning" | "destructive" | "secondary"> =
  {
    pending: "secondary",
    ready: "success",
    update: "default",
    duplicate: "warning",
    invalid: "destructive",
    skipped: "secondary",
  };

/*
 * Teinte des lignes par état : un liseré à gauche et un fond léger, pour que plusieurs dizaines
 * de lignes restent lisibles dans les deux thèmes.
 *
 * Le fond passe par `--row-bg` plutôt que d'être posé sur la ligne : la cellule épinglée à droite
 * doit le repeindre elle-même (une cellule `sticky` sort du rendu de la ligne, et une cellule
 * translucide laisserait voir les colonnes qui défilent dessous). D'où des couleurs mélangées au
 * fond de la carte (opaque), et non à `transparent`.
 */
const ROW_TONE: Record<RowState, string> = {
  pending: "",
  ready:
    "[--row-bg:color-mix(in_oklab,var(--success)_7%,var(--card))] [&>td:first-child]:shadow-[inset_3px_0_0_var(--success)]",
  update:
    "[--row-bg:color-mix(in_oklab,var(--primary)_8%,var(--card))] [&>td:first-child]:shadow-[inset_3px_0_0_var(--primary)]",
  duplicate:
    "[--row-bg:color-mix(in_oklab,var(--warning)_8%,var(--card))] [&>td:first-child]:shadow-[inset_3px_0_0_var(--warning)]",
  invalid:
    "[--row-bg:color-mix(in_oklab,var(--destructive)_9%,var(--card))] [&>td:first-child]:shadow-[inset_3px_0_0_var(--destructive)]",
  // Une ligne ignorée est grisée et barrée : présente, mais hors de l'import. L'opacité de la
  // ligne estompe aussi la cellule épinglée, qui reste au diapason.
  skipped: "opacity-55 [&_input]:line-through [&_select]:line-through",
};

/*
 * La colonne des actions reste épinglée au bord droit pendant que les colonnes du fichier
 * défilent dessous : avec tous les champs reconnus, « Ignorer » et la corbeille seraient sinon
 * au bout d'un long défilement horizontal, hors de portée de la ligne qu'on regarde. Le filet à
 * gauche marque la couture entre ce qui défile et ce qui reste.
 * Sur téléphone, elle ne l'est pas : épinglée, elle occupait le tiers de l'écran et ne laissait
 * presque rien voir des champs ; elle vient alors en bout de ligne, comme les autres.
 */
const STICKY =
  "w-px whitespace-nowrap sm:sticky sm:right-0 sm:before:absolute sm:before:inset-y-0 sm:before:left-0 sm:before:w-px sm:before:bg-border";

/*
 * Largeur minimale du champ d'une colonne, selon ce qu'il contient : posée sur le contenu de la
 * cellule (un champ `w-full` ne réclame aucune largeur au tableau, qui le serrait jusqu'à couper
 * une adresse e-mail ordinaire).
 */
const FIELD_MIN_WIDTH: Record<string, string> = {
  // Une adresse de 33 caractères, ordinaire (prenom.nom-compose@etic-insa.com), y tient en entier.
  email: "min-w-76",
  first_name: "min-w-40",
  last_name: "min-w-40",
  phone: "min-w-44",
  birth_date: "min-w-40",
};
const FIELD_MIN_WIDTH_DEFAULT = "min-w-36";

const CELL_ERROR = "mt-1 text-xs whitespace-normal text-destructive";
const CELL_NOTE = "mt-1 text-xs whitespace-normal text-muted-foreground";

/** En-tête de colonne : son titre, suivi d'une icône « i » qui ouvre son explication quand elle
 * en a une, et `detail` en dessous. */
function ColumnHeading({
  help,
  detail,
  children,
}: {
  help?: string | null;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <span className="inline-flex items-center gap-1">
        {children}
        {help ? (
          <Toggletip
            explication={help}
            className="inline-flex rounded-full text-muted-foreground hover:text-foreground"
          >
            <InfoIcon aria-hidden className="size-3.5" />
          </Toggletip>
        ) : null}
      </span>
      {detail}
    </div>
  );
}

export interface ImportTableProps {
  /** Les lignes affichées (filtres appliqués), dans l'ordre. */
  rows: MemberImportRowIn[];
  states: Map<string, RowState>;
  serverByKey: Map<string, MemberImportRowOut | undefined>;
  fields: MemberImportFieldSpec[];
  /** Les colonnes mobiles, dans l'ordre choisi — poste d'affectation compris. */
  columns: ImportColumn[];
  /** `null` masque la colonne « poste d'affectation ». */
  positionGroups: PositionGroup[] | null;
  /** L'année de mandat sur laquelle les postes créeront des mandats. */
  mandateYear?: string;
  /** `null` : pas de colonne de sélection (elle suit celle du poste d'affectation). */
  selection: RowSelectionState | null;
  allSelected: boolean;
  someSelected: boolean;
  /** Aucune ligne affichée ne peut être sélectionnée. */
  noneSelectable: boolean;
  onSelectAll: (checked: boolean) => void;
  onSelectRow: (row: MemberImportRowIn, checked: boolean, extendRange: boolean) => void;
  onValue: (key: string, field: string, value: string) => void;
  onMode: (key: string, mode: MemberImportMode) => void;
  onPosition: (key: string, positionId: string) => void;
  onRemove: (key: string) => void;
  /** Cadre du tableau, où la barre d'actions groupées rend le focus (`meta.racine`). */
  racine?: RefObject<HTMLDivElement | null>;
}

/** Le tableau d'aperçu, éditable cellule par cellule. */
export function ImportTable({
  rows,
  states,
  serverByKey,
  fields,
  columns,
  positionGroups,
  mandateYear,
  selection,
  allSelected,
  someSelected,
  noneSelectable,
  onSelectAll,
  onSelectRow,
  onValue,
  onMode,
  onPosition,
  onRemove,
  racine,
}: ImportTableProps) {
  const selectable = selection !== null;
  return (
    <div ref={racine} className="min-w-0 overflow-hidden rounded-md border">
      <Table aria-label="Lignes à importer">
        <TableHeader>
          <TableRow>
            {selectable ? (
              <TableHead className="w-8">
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected && !allSelected}
                  disabled={noneSelectable}
                  onCheckedChange={(checked) => onSelectAll(checked)}
                  aria-label="Sélectionner toutes les lignes affichées"
                />
              </TableHead>
            ) : null}
            <TableHead>État</TableHead>
            {columns.map((column) =>
              column.kind === "position" ? (
                <TableHead key={column.key} className="h-auto py-2 align-top">
                  <ColumnHeading
                    help={POSITION_COLUMN_HELP}
                    // L'année des mandats que les postes créeront.
                    detail={
                      mandateYear ? (
                        <span className="text-xs font-normal text-muted-foreground">
                          {mandateYear}
                        </span>
                      ) : null
                    }
                  >
                    {POSITION_COLUMN_LABEL}
                  </ColumnHeading>
                </TableHead>
              ) : (
                <TableHead key={column.key} className="h-auto py-2 align-top">
                  <ColumnHeading help={column.field.help}>
                    <span>
                      {column.field.label}
                      {column.field.required ? <RequiredMark /> : null}
                    </span>
                  </ColumnHeading>
                </TableHead>
              ),
            )}
            <TableHead className={cn(STICKY, "z-2 bg-card")}>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <ImportRow
              key={row.key}
              row={row}
              state={states.get(row.key) ?? "ready"}
              server={serverByKey.get(row.key)}
              fields={fields}
              columns={columns}
              positionGroups={positionGroups}
              selected={selection?.[row.key] === true}
              onSelect={selectable ? onSelectRow : undefined}
              onValue={onValue}
              onMode={onMode}
              onPosition={onPosition}
              onRemove={onRemove}
            />
          ))}
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell
                colSpan={2 + columns.length + (selectable ? 1 : 0)}
                className="h-16 text-center text-muted-foreground"
              >
                Aucune ligne ne correspond aux filtres.
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </div>
  );
}

/** Le badge d'état d'une ligne : un mot, et la formulation complète en infobulle. */
function StateBadge({ state }: { state: RowState }) {
  return (
    <ExplainedBadge explication={STATE_LABEL[state]}>
      <Badge variant={BADGE_VARIANT[state]}>{STATE_BADGE_LABEL[state]}</Badge>
    </ExplainedBadge>
  );
}

/**
 * One line of the import table.
 *
 * Extracted and memoised for one reason: without it, typing a single character re-rendered the
 * whole table — five hundred lines and their several thousand inputs — because `setRows` hands
 * back a new array and the row's JSX was inline in the page's `map`. Measured at 500 lines, a
 * keystroke went from tens of milliseconds to about one. (The library's `DataTable` rebuilds
 * every TanStack row when its data changes, hence the hand-rendered table.)
 *
 * Which is why every prop below is either a primitive or an identity-stable value: `row` (only
 * the edited one is a new object), `state`, `server` (rebuilt only when a validation lands), the
 * memoised field lists and the `useCallback`-stable handlers. Add a prop rebuilt on each render
 * — an object literal, an inline arrow — and the memoisation silently stops working.
 *
 * The field errors are read *here* rather than passed down: `rowErrors` caches them per row
 * object, so this is the same object the page's own map holds (it needs the counters and the
 * « état » filter), computed once per edited line.
 */
const ImportRow = memo(function ImportRow({
  row,
  state,
  server,
  fields,
  columns,
  positionGroups,
  selected,
  onSelect,
  onValue,
  onMode,
  onPosition,
  onRemove,
}: {
  row: MemberImportRowIn;
  state: RowState;
  server: MemberImportRowOut | undefined;
  fields: MemberImportFieldSpec[];
  columns: ImportColumn[];
  positionGroups: PositionGroup[] | null;
  selected: boolean;
  onSelect?: (row: MemberImportRowIn, checked: boolean, extendRange: boolean) => void;
  onValue: (key: string, field: string, value: string) => void;
  onMode: (key: string, mode: MemberImportMode) => void;
  onPosition: (key: string, positionId: string) => void;
  onRemove: (key: string) => void;
}) {
  const errors: Record<string, string> = {
    ...rowErrors(row, fields),
    ...(server?.field_errors ?? {}),
  };
  const positionError = server?.position_error ?? null;
  const skipped = row.mode === "skip";
  const email = row.values.email || "cette ligne";

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      className={cn(
        "bg-(--row-bg) [--row-bg:var(--card)] hover:bg-(--row-bg) data-[state=selected]:bg-(--row-bg)",
        ROW_TONE[state],
      )}
    >
      {onSelect ? (
        <TableCell className="w-8 align-top">
          <Checkbox
            checked={selected}
            // Ignorée : en lecture seule plutôt que désactivée, la case reste un arrêt clavier
            // qui dit pourquoi (la ligne ne reçoit pas de poste, sa case non plus).
            readOnly={skipped}
            aria-disabled={skipped || undefined}
            aria-label={`Sélectionner ${email}`}
            aria-describedby={skipped ? `${row.key}-verrou` : undefined}
            className="mt-2"
            onCheckedChange={(checked, details) => {
              if (skipped) return;
              onSelect(row, checked, (details.event as Partial<MouseEvent>).shiftKey === true);
            }}
          />
          {skipped ? (
            <span id={`${row.key}-verrou`} hidden>
              Ligne ignorée : elle ne reçoit pas de poste.
            </span>
          ) : null}
        </TableCell>
      ) : null}
      <TableCell className="align-top">
        {/* À hauteur des champs (h-8) : le badge se lit sur la même ligne que leur texte. */}
        <div className="flex h-8 items-center">
          <StateBadge state={state} />
        </div>
        {/* The badge already says « Mise à jour »; all this line has left to say is *which*
            fiche the row lands on. A sentence would wrap three times in a column this narrow —
            the arrow says « vers » and the full wording stays one hover away. */}
        {server?.existing ? (
          <p className="mt-1 flex max-w-48 items-center gap-1 text-xs text-muted-foreground">
            <ArrowRightIcon className="size-3 shrink-0" aria-hidden />
            <Tooltip>
              <TooltipTrigger
                render={
                  <ButtonLink
                    href={`/members/${server.existing.id}`}
                    variant="link"
                    size="inline"
                    className="min-w-0 text-xs"
                  />
                }
              >
                <span className="truncate">{server.existing.label}</span>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                Complète la fiche de {server.existing.label} : cette adresse est déjà enregistrée.
                Les cellules vides du fichier ne modifient rien.
              </TooltipContent>
            </Tooltip>
          </p>
        ) : null}
        {server?.errors.map((error) => (
          <p key={error} className={CELL_ERROR}>
            {error}
          </p>
        ))}
      </TableCell>

      {columns.map((column) =>
        column.kind === "field" ? (
          <TableCell key={column.key} className="align-top">
            <div className={FIELD_MIN_WIDTH[column.key] ?? FIELD_MIN_WIDTH_DEFAULT}>
              <CellInput
                field={column.field}
                value={row.values[column.key] ?? ""}
                invalid={Boolean(errors[column.key])}
                disabled={skipped}
                onChange={(value) => onValue(row.key, column.key, value)}
              />
            </div>
            {errors[column.key] ? <p className={CELL_ERROR}>{errors[column.key]}</p> : null}
            {server?.conflicts
              .filter((conflict) => conflict.field === column.key)
              .map((conflict) => (
                <p key={conflict.field} className={CELL_NOTE}>
                  Actuellement : {displayValueOrEmpty(conflict.field, conflict.current)}
                </p>
              ))}
          </TableCell>
        ) : positionGroups ? (
          <TableCell key={column.key} className="min-w-52 align-top">
            <PositionSelect
              value={row.position_id ?? ""}
              fileName={row.position_name ?? null}
              groups={positionGroups}
              knownName={server?.position ?? null}
              invalid={positionError !== null}
              disabled={skipped}
              onChange={(value) => onPosition(row.key, value)}
            />
            {positionError ? <p className={CELL_ERROR}>{positionError}</p> : null}
            {/* What the member holds this year — the error above already names it. */}
            {server?.current_position && !positionError ? (
              <p className={CELL_NOTE}>
                {server.mandate_action === "unchanged"
                  ? "Déjà à ce poste cette année"
                  : `Actuellement : ${server.current_position}`}
              </p>
            ) : null}
          </TableCell>
        ) : null,
      )}

      <TableCell className={cn(STICKY, "z-1 bg-(--row-bg) align-top")}>
        <div className="flex items-center gap-1">
          <TooltipButton
            variant="outline"
            size="sm"
            onClick={() => onMode(row.key, skipped ? "import" : "skip")}
            infobulle={
              skipped
                ? "Réintégrer la ligne dans l'import"
                : "Exclure la ligne de l'import (elle reste affichée)"
            }
          >
            {skipped ? "Réintégrer" : "Ignorer"}
          </TooltipButton>
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            infobulle="Supprimer cette ligne"
            destructif
            onClick={() => onRemove(row.key)}
          >
            <TrashIcon />
          </TooltipButton>
        </div>
      </TableCell>
    </TableRow>
  );
});

/** One editable cell, shaped by the field's kind (date picker, controlled list, plain text). */
function CellInput({
  field,
  value,
  invalid,
  disabled,
  onChange,
}: {
  field: MemberImportFieldSpec;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  if (field.kind === "enum") {
    const options = field.options ?? [];
    // A value no option carries would otherwise render as a *blank* select: the cell would look
    // empty while holding something, and the admin would read « Valeur invalide » under a field
    // they see nothing wrong with. So the offending value gets an option of its own — the same
    // reasoning as the date below, which falls back to a text input rather than blank out. It is
    // shown verbatim: an unknown code has no wording, and inventing one would hide the problem.
    const unknown = value !== "" && !options.includes(value);
    // The option's value stays the stored code — it is what the commit sends back — while the
    // admin reads « Mme », as everywhere else in the application.
    const label = (option: string) =>
      option === "" ? "—" : options.includes(option) ? displayValue(field.key, option) : option;
    return (
      <Select<string>
        value={value}
        disabled={disabled}
        onValueChange={(next) => onChange(next ?? "")}
      >
        <SelectTrigger
          className="w-full"
          aria-label={field.label}
          aria-invalid={invalid || undefined}
        >
          <SelectValue>{label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="">—</SelectItem>
          {unknown ? <SelectItem value={value}>{value}</SelectItem> : null}
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {label(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  // A date the file wrote in another format (04/05/1999) cannot be shown by a date picker —
  // it would silently blank out. Fall back to a text input so the admin sees, and can fix,
  // exactly what the file contained.
  const date = field.kind === "date" ? lireDateIso(value) : undefined;
  if (field.kind === "date" && (value === "" || date !== undefined)) {
    return (
      <DatePicker
        className="min-w-36"
        aria-label={field.label}
        aria-invalid={invalid || undefined}
        valeur={date}
        listesMoisAnnee
        disabled={disabled}
        // Une saisie illisible : le sélecteur le dit sous le champ, la cellule garde sa valeur.
        onValeurChange={(next, { invalide }) => {
          if (!invalide) onChange(ecrireDateIso(next) ?? "");
        }}
        {...NO_AUTOFILL}
      />
    );
  }

  return (
    <Input
      type="text"
      // Sur mobile, le clavier de l'e-mail porte « @ » et « . » sans passer par les symboles.
      inputMode={field.kind === "email" ? "email" : undefined}
      aria-label={field.label}
      aria-invalid={invalid || undefined}
      value={value}
      disabled={disabled}
      placeholder={field.kind === "date" ? "AAAA-MM-JJ" : undefined}
      onChange={(e) => onChange(e.target.value)}
      {...NO_AUTOFILL}
    />
  );
}

/** The positions as option groups by pole: shared by each line's menu and the bulk bar's, so
 * both always offer the same list with the same labels. */
export function PositionGroupOptions({ groups }: { groups: PositionGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <SelectGroup key={group.pole}>
          <SelectLabel>{group.poleName}</SelectLabel>
          {group.positions.map((position) => (
            <SelectItem key={position.id} value={position.id}>
              {position.name}
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}

/** The name of the position `id` among `groups`, or `undefined` when none carries it. */
export function positionName(groups: PositionGroup[], id: string): string | undefined {
  for (const group of groups) {
    const position = group.positions.find((p) => p.id === id);
    if (position) return position.name;
  }
  return undefined;
}

/** Option value standing for the file's unmatched « Poste » cell (never a position id). */
const FILE_CELL_VALUE = "__file__";

/**
 * The « poste d'affectation » of one line: « — » (neutral, no mandate touched) or a position,
 * grouped by pole. A value no option carries — a position deleted since the draft was saved, or
 * the list not loaded — keeps an option of its own, named by the server when it can, rather than
 * blanking the select into a « — » it does not hold (same reasoning as `CellInput`).
 */
function PositionSelect({
  value,
  fileName,
  groups,
  knownName,
  invalid,
  disabled,
  onChange,
}: {
  value: string;
  /** The file's « Poste » cell, when it matched no position the menu offers. */
  fileName: string | null;
  groups: PositionGroup[];
  knownName: string | null;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  // A cell that matched nothing is shown as written — never as « — », which would claim the line
  // creates no mandate while the server is about to resolve, or refuse, that name.
  const selected = value === "" && fileName !== null ? FILE_CELL_VALUE : value;
  const unknown = value !== "" && positionName(groups, value) === undefined;
  const fileLabel = knownName ?? `« ${fileName} »`;
  const unknownLabel = knownName ?? "Poste inconnu";
  const label = (option: string) =>
    option === ""
      ? "—"
      : option === FILE_CELL_VALUE
        ? fileLabel
        : (positionName(groups, option) ?? unknownLabel);
  return (
    <Select<string>
      value={selected}
      disabled={disabled}
      onValueChange={(next) => onChange(next === null || next === FILE_CELL_VALUE ? "" : next)}
    >
      <SelectTrigger
        className="w-full"
        aria-label={POSITION_COLUMN_LABEL}
        aria-invalid={invalid || undefined}
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="">—</SelectItem>
        {selected === FILE_CELL_VALUE ? (
          <SelectItem value={FILE_CELL_VALUE}>{fileLabel}</SelectItem>
        ) : null}
        {unknown ? <SelectItem value={value}>{unknownLabel}</SelectItem> : null}
        <PositionGroupOptions groups={groups} />
      </SelectContent>
    </Select>
  );
}
