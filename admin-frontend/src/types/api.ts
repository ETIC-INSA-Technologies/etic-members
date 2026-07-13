/**
 * Types mirror the JSON shapes documented in `CAHIER_DES_CHARGES.md` (cahier des
 * charges) §11-17 and the data model §8. Fields marked "assumed" are not
 * shown verbatim in an example payload but are documented as columns on the
 * corresponding table (§8) and are reasonably expected to appear in list/get
 * responses (e.g. `is_system`, timestamps).
 */

export type MemberStatus = "active" | "alumni" | "disabled";

// A member is either a real person or a functional/role account (ex.
// responsable.dsi@etic-insa.com), which has no mandate and no membership form.
export type AccountType = "person" | "functional";

// ---------------------------------------------------------------------------
// Error envelope (ARCHITECTURE.md §8 / cahier §11.2)
// ---------------------------------------------------------------------------

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown> | null;
  };
}

/**
 * Codes d'erreur 409 des utilitaires à brouillon (import CSV, passation). Les trois disent la
 * même chose sous trois angles : ce que l'écran affiche n'est plus ce que le serveur détient.
 */
export const DRAFT_CONFLICT = "draft_conflict"; // quelqu'un d'autre a écrit depuis notre lecture
export const DRAFT_COMPLETED = "draft_completed"; // le brouillon a déjà été commité
export const PLAN_CHANGED = "plan_changed"; // le plan validé ne correspond plus à la base

/** `details` d'un 409 `draft_conflict`. */
export interface DraftConflictDetails {
  current_version: number;
  updated_by_label: string | null;
}

// ---------------------------------------------------------------------------
// /me
// ---------------------------------------------------------------------------

export interface MeResponse {
  member_id: string;
  google_sub: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role: string | null; // functional accounts only — their display label
  account_type: AccountType;
  status: MemberStatus;
  phone: string | null; // person accounts only
  birth_date: string | null; // person accounts only, ISO date
  profile_picture_url: string | null;
  groups: string[];
  permissions: string[];
  // True when the member holds the wildcard permission "*" (super administrateur).
  is_superadmin: boolean;
}

/**
 * Body of `PATCH /me`. Deliberately narrow: the backend only lets a member change these
 * fields on themselves (`services.members.SELF_EDITABLE_FIELDS` — person fields — and
 * `FUNCTIONAL_SELF_EDITABLE_FIELDS` — `role`; fields of the other account type are
 * ignored). The profile photo is changed through the dedicated file endpoints, not here.
 */
export interface MeUpdateRequest {
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  role?: string | null;
}

export interface MeGroupsResponse {
  member_id: string;
  groups: Array<{ id: string; code: string; name: string }>;
}

export interface MePermissionsResponse {
  member_id: string;
  permissions: string[];
}

export interface AuthzCheckRequest {
  permission: string;
}

export interface AuthzCheckResponse {
  allowed: boolean;
  permission: string;
}

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------

export interface Member {
  id: string;
  email: string;
  email_verified: boolean;
  first_name: string | null;
  last_name: string | null;
  phone: string | null; // person accounts only
  birth_date: string | null; // person accounts only, ISO date (YYYY-MM-DD)
  role: string | null; // functional accounts only
  status: MemberStatus;
  account_type: AccountType;
  hubspot_id: string | null; // external CRM (HubSpot) identifier
  slack_id: string | null; // Slack member identifier
  created_at: string; // ISO timestamp, account creation
  last_login_at: string | null; // ISO timestamp of last authentication, null if never
  is_superadmin: boolean; // holds the wildcard permission "*"
  // Positions held on the current mandate year; empty when the member holds none.
  current_positions: string[];
}

export type MandateType =
  | "president"
  | "secretary_general"
  | "treasurer"
  | "board"
  | "member"
  | "other";

export const MANDATE_TYPE_LABELS: Record<MandateType, string> = {
  president: "Président",
  secretary_general: "Secrétaire général",
  treasurer: "Trésorier",
  board: "Conseil d'administration",
  member: "Membre",
  other: "Autre",
};

export const MANDATE_TYPE_OPTIONS: { value: MandateType; label: string }[] = (
  Object.keys(MANDATE_TYPE_LABELS) as MandateType[]
).map((value) => ({ value, label: MANDATE_TYPE_LABELS[value] }));

export function mandateTypeLabel(type: string): string {
  return MANDATE_TYPE_LABELS[type as MandateType] ?? type;
}

/** Human label of a position category (alias of the mandate-type label). */
export const positionCategoryLabel = mandateTypeLabel;

export interface Mandate {
  id: string;
  position_id: string;
  position: string; // human label of the position (poste)
  category: MandateType;
  is_board: boolean;
  pole: string; // read-only: code of the held position's pole
  mandate_year: string; // YYYY-YYYY
}

/** A group a member holds because they occupy a position on the current mandate. */
export interface InheritedGroup {
  code: string;
  name: string;
  position_code: string;
  position_name: string;
}

export interface MemberDetail {
  id: string;
  google_sub: string;
  email: string;
  email_verified: boolean;
  first_name: string | null;
  last_name: string | null;
  phone: string | null; // person accounts only
  birth_date: string | null; // person accounts only, ISO date (YYYY-MM-DD)
  role: string | null; // functional accounts only
  status: MemberStatus;
  account_type: AccountType;
  hubspot_id: string | null; // external CRM (HubSpot) identifier
  slack_id: string | null; // Slack member identifier
  groups: string[]; // directly-assigned groups (removable)
  inherited_groups: InheritedGroup[]; // imposed by the current mandate's position (locked)
  mandates: Mandate[];
  permissions: string[];
  created_at: string; // ISO timestamp, account creation
  last_login_at: string | null; // ISO timestamp of last authentication, null if never
  is_superadmin: boolean; // holds the wildcard permission "*"
  // assumed present per members table (§8.2), not shown in the example payload
  profile_picture_url?: string | null;
  membership_form_url?: string | null;
  updated_at?: string;
  disabled_at?: string | null;
}

export interface PaginatedMembers {
  items: Member[];
  limit: number;
  offset: number;
  total: number;
}

export interface MemberCreateRequest {
  // Optional: omitted from the admin UI. When absent, the backend stores a placeholder and
  // completes the real Google sub on first login, matching on the verified email.
  google_sub?: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  role?: string | null;
  status?: MemberStatus;
  account_type?: AccountType;
  hubspot_id?: string | null;
  slack_id?: string | null;
}

export interface MemberUpdateRequest {
  email?: string;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
  birth_date?: string | null;
  role?: string | null;
  status?: MemberStatus;
  account_type?: AccountType;
  hubspot_id?: string | null;
  slack_id?: string | null;
}

export interface MemberDisableResponse {
  id: string;
  status: MemberStatus;
  disabled_at: string;
}

export interface MemberGroupAssignRequest {
  group_code: string;
}

export interface MemberGroupAssignResponse {
  member_id: string;
  group_code: string;
  assigned: boolean;
}

export interface MemberGroupRemoveResponse {
  member_id: string;
  group_code: string;
  removed: boolean;
}

export interface MembersListParams {
  status?: MemberStatus | "";
  group?: string;
  account_type?: AccountType | "";
  search?: string;
  sort_by?: string;
  sort_dir?: SortDir;
  limit?: number;
  offset?: number;
}

export type SortDir = "asc" | "desc";

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export interface Group {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  is_system?: boolean; // assumed present per groups table (§8.3)
  // Groupe indispensable à l'application (superadministrateur) : suppression, retrait du
  // tag critique et détachement de `*` impossibles, même pour un superadministrateur.
  is_core?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface GroupsListResponse {
  items: Group[];
}

export interface GroupCreateRequest {
  code: string;
  name: string;
  description?: string;
}

export interface GroupUpdateRequest {
  name?: string;
  description?: string;
  // Add/remove the "critical" tag. Only a super administrateur may change it (server-enforced).
  is_system?: boolean;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export interface Permission {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  scope?: string | null; // assumed present per permissions table (§8.4)
  is_system?: boolean; // assumed present per permissions table (§8.4)
  // Permission câblée dans le code de l'application : suppression impossible,
  // même pour un superadministrateur.
  is_core?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface PermissionsListResponse {
  items: Permission[];
  total: number;
  limit: number;
  offset: number;
}

export interface PermissionsListParams {
  limit?: number;
  offset?: number;
  /** Restreint aux permissions d'une application (codes commençant par "{app}."). */
  app?: string;
}

/** Préfixes d'application valides pour les codes de permission
 * (eticmembers + codes des applications déclarées). */
export interface PermissionPrefixesResponse {
  items: string[];
}

export interface PermissionCreateRequest {
  code: string;
  name: string;
  description?: string;
}

export interface PermissionUpdateRequest {
  name?: string;
  description?: string;
  // Add/remove the "critical" tag. Only a super administrateur may change it (server-enforced).
  is_system?: boolean;
}

export interface GroupPermissionAssignRequest {
  permission_code: string;
}

export interface GroupPermissionAssignResponse {
  group_id: string;
  permission_code: string;
  assigned: boolean;
}

export interface GroupPermissionRemoveResponse {
  group_id: string;
  permission_code: string;
  removed: boolean;
}

// ---------------------------------------------------------------------------
// Applications (satellite apps) — shapes assumed from the `applications`
// table (§8.8); the cahier does not show explicit request/response examples
// for these endpoints. Confirm exact shape with Agent C.
// ---------------------------------------------------------------------------

export interface Application {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  base_url?: string | null;
  is_active: boolean;
  /** SSO: whether the app may send users through the /authorize flow. */
  sso_enabled: boolean;
  /** Exact-match whitelist of SSO callback URIs. */
  redirect_uris: string[];
  created_at?: string;
  updated_at?: string;
}

export interface ApplicationsListResponse {
  items: Application[];
}

export interface ApplicationCreateRequest {
  code: string;
  name: string;
  description?: string;
  base_url?: string;
  sso_enabled?: boolean;
  redirect_uris?: string[];
}

export interface ApplicationUpdateRequest {
  name?: string;
  description?: string;
  base_url?: string;
  is_active?: boolean;
  sso_enabled?: boolean;
  redirect_uris?: string[];
}

// ---------------------------------------------------------------------------
// SSO (satellite login through ETIC Members)
// ---------------------------------------------------------------------------

export interface SsoAuthorizeRequest {
  app_code: string;
  redirect_uri: string;
  state?: string;
}

export interface SsoAuthorizeResponse {
  /** Whitelisted redirect_uri with the one-time code (+ state) appended. */
  redirect_url: string;
  app_name: string;
}

// ---------------------------------------------------------------------------
// Mandat
// ---------------------------------------------------------------------------

export interface CurrentPresidentResponse {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  mandate: {
    position: string;
    category: string;
    pole: string;
    mandate_year: string;
  };
}

export interface BoardMember {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  position_id: string;
  position: string;
  category: MandateType;
  is_board: boolean;
  pole: string;
  mandate_year: string;
}

export interface CurrentBoardResponse {
  items: BoardMember[];
}

export interface Officer {
  id: string;
  member_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string;
  position_id: string;
  position: string;
  category: MandateType;
  is_board: boolean;
  pole: string;
  mandate_year: string;
}

export interface CurrentOfficersResponse {
  mandate_year: string | null;
  president: Officer | null;
  treasurer: Officer | null;
  secretary_general: Officer | null;
}

export interface MandateListItem {
  id: string;
  member_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string;
  position_id: string;
  position: string;
  category: MandateType;
  is_board: boolean;
  pole: string;
  mandate_year: string;
}

export interface MandateListResponse {
  items: MandateListItem[];
}

export interface MandateYearsResponse {
  items: string[];
  /** Current mandate year, computed server-side from the mandate changeover date. */
  current: string;
  /**
   * Mandate years offered in the create/edit dropdown: from the configured start year
   * up to the current one (plus the next year revealed a month early). Most recent first.
   */
  selectable: string[];
}

export interface MandateCreateRequest {
  member_id: string;
  position_id: string;
  mandate_year: string;
}

export interface MandateUpdateRequest {
  position_id: string;
  mandate_year: string;
}

// ---------------------------------------------------------------------------
// Poles — controlled list, admin-manageable (§17.1, ARCHITECTURE §7).
// Shape assumed consistent with groups/permissions list style.
// ---------------------------------------------------------------------------

export interface Pole {
  id: string;
  code: string;
  name: string;
}

export interface PolesListResponse {
  items: Pole[];
}

export interface PoleCreateRequest {
  code: string;
  name: string;
}

export interface PoleUpdateRequest {
  name: string;
  description?: string | null;
}

// ---------------------------------------------------------------------------
// Positions ("postes") — official association functions with mandatory groups.
// ---------------------------------------------------------------------------

export interface Position {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  category: MandateType;
  pole: string; // code of the pole this position belongs to
  is_board: boolean;
  // Derived server-side: true while the position grants at least one critical group.
  // Not settable — it follows `groups`.
  is_critical: boolean;
  groups: string[]; // group codes granted to whoever holds this position
  created_at: string; // ISO timestamp
  updated_at: string; // ISO timestamp
}

export interface PositionsListResponse {
  items: Position[];
}

export interface PositionCreateRequest {
  code: string;
  name: string;
  description?: string | null;
  category: MandateType;
  pole: string;
  groups: string[];
}

export interface PositionUpdateRequest {
  name: string;
  description?: string | null;
  category: MandateType;
  pole: string;
  groups: string[];
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

export interface LogEntry {
  id: string;
  actor_member_id?: string | null;
  action: string;
  resource_type: string;
  resource_id?: string | null;
  old_value?: Record<string, unknown> | null;
  new_value?: Record<string, unknown> | null;
  ip_address?: string | null;
  user_agent?: string | null;
  created_at: string;
  // Human-readable labels resolved server-side; raw ids remain for the detail view.
  actor_label?: string | null;
  resource_label?: string | null;
}

export interface LogsListParams {
  action?: string;
  resource_type?: string;
  actor_member_id?: string;
  limit?: number;
  offset?: number;
}

export interface PaginatedLogs {
  items: LogEntry[];
  limit: number;
  offset: number;
  total: number;
}

export interface LogFacets {
  actions: string[];
  resource_types: string[];
}

export type ServerEventLevel = "warning" | "error" | "critical";

export interface ServerEvent {
  id: string;
  level: ServerEventLevel;
  source: string;
  message: string;
  detail?: string | null;
  context?: Record<string, unknown> | null;
  http_method?: string | null;
  path?: string | null;
  status_code?: number | null;
  resolved: boolean;
  resolved_at?: string | null;
  resolved_by_member_id?: string | null;
  resolved_by_label?: string | null;
  created_at: string;
}

export interface ServerEventsListParams {
  level?: ServerEventLevel;
  source?: string;
  resolved?: boolean;
  limit?: number;
  offset?: number;
}

export interface PaginatedServerEvents {
  items: ServerEvent[];
  limit: number;
  offset: number;
  total: number;
}

// --- Server management: metrics ------------------------------------------------

export interface DiskMetrics {
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
}

export interface SystemMetrics {
  generated_at: string;
  app: {
    environment: string;
    python_version: string;
    uptime_seconds: number;
  };
  system: {
    cpu_count: number | null;
    load_1m: number | null;
    load_5m: number | null;
    load_15m: number | null;
    memory: {
      total_bytes: number | null;
      available_bytes: number | null;
    };
    disk: DiskMetrics;
  };
  database: {
    engine: string;
    reachable: boolean;
    latency_ms: number | null;
    size_bytes: number | null;
    active_connections: number | null;
  };
  incidents: {
    open_critical: number;
    open_error: number;
    open_warning: number;
    last_24h: number;
  };
  backups: {
    last_db_backup_at: string | null;
    // null = unknown (no backup yet, or an unparsable cadence); true = the schedule
    // expected a more recent run than the newest backup on disk.
    db_backup_overdue: boolean | null;
    last_media_snapshot_at: string | null;
    media_backup_overdue: boolean | null;
  };
}

// --- Server management: backups inventory ---------------------------------------

export interface BackupFile {
  filename: string;
  size_bytes: number;
  created_at: string;
}

/** What « Sauvegarder maintenant » can force. */
export type BackupTarget = "database" | "media";

/**
 * A forced backup. It is taken by the backup service, not by the API, so it runs
 * asynchronously: the request returns a `pending` run whose status then walks
 * pending -> running -> success | failed within a few seconds.
 */
export interface BackupRun {
  id: string;
  target: BackupTarget;
  status: "pending" | "running" | "success" | "failed";
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  message: string | null;
}

export interface DbBackupsInfo {
  available: boolean;
  directory: string;
  max_count: number;
  /** Live cadence from the settings (5-field CRON, UTC). */
  cron: string;
  next_run_at: string | null;
  count: number;
  total_size_bytes: number;
  last_backup_at: string | null;
  overdue: boolean | null;
  /** Last forced backup (« Sauvegarder maintenant »); null if never forced. */
  last_run: BackupRun | null;
  backups: BackupFile[];
}

export interface MediaSnapshot {
  name: string;
  created_at: string;
  file_count: number;
  size_bytes: number;
}

export interface MediaBackupsInfo {
  available: boolean;
  directory: string;
  cron: string;
  next_run_at: string | null;
  max_snapshots: number;
  mirror_file_count: number;
  mirror_size_bytes: number;
  mirror_updated_at: string | null;
  snapshots: MediaSnapshot[];
  last_snapshot_at: string | null;
  overdue: boolean | null;
  /** Last forced backup (« Sauvegarder maintenant »); null if never forced. */
  last_run: BackupRun | null;
  /** True bytes consumed (hardlinked snapshot files counted once). */
  real_disk_usage_bytes: number;
}

export interface BackupsOverview {
  generated_at: string;
  database: DbBackupsInfo;
  media: MediaBackupsInfo;
  disk: DiskMetrics;
}

// --- Server management: internal media storage -----------------------------------

export type StoredFileKind = "photo" | "membership_form";

/** referenced = pointed at by a member row; orphan = will be reaped; temp = in-progress write. */
export type StoredFileStatus = "referenced" | "orphan" | "temp";

export interface StoredFile {
  kind: StoredFileKind;
  filename: string;
  size_bytes: number;
  modified_at: string;
  content_type: string | null;
  member_id: string | null;
  member_label: string | null;
  member_account_type: "person" | "functional" | null;
  status: StoredFileStatus;
}

export interface StorageKindStats {
  count: number;
  size_bytes: number;
}

export interface StorageOverview {
  generated_at: string;
  available: boolean;
  directory: string;
  total_count: number;
  total_size_bytes: number;
  photos: StorageKindStats;
  membership_forms: StorageKindStats;
  disk: DiskMetrics;
  files: StoredFile[];
}

// --- Application settings (Paramètres page) --------------------------------------
export interface AppSettingsValues {
  db_backup_max_count: number;
  media_backup_max_count: number;
  db_backup_cron: string;
  media_backup_cron: string;
  /** Mandate changeover day (MM-DD): the date the new mandate year starts, e.g. "04-01". */
  mandate_changeover: string;
  /** First mandate year offered in the dropdown, as its starting year (e.g. 2010). */
  mandate_start_year: number;
  /** Max profile-photo upload size, in bytes. */
  max_photo_size_bytes: number;
  /** Max membership-form (PDF) upload size, in bytes. */
  max_membership_form_size_bytes: number;
  /** Global cap on any request body, in bytes. Must be >= both per-file caps above. */
  max_request_body_bytes: number;
}

export interface AppSettings extends AppSettingsValues {
  /** The .env defaults for the same fields, shown as hints in the UI. */
  defaults: AppSettingsValues;
}

export type AppSettingsUpdate = Partial<AppSettingsValues>;

// --- Annual mandate handover (« passation ») -----------------------------------------

export type HandoverDecisionKind = "keep" | "change" | "leave";

/** A current-year mandate: the read-only reference half of the handover table. */
export interface HandoverRow {
  mandate_id: string;
  member_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string;
  member_status: MemberStatus;
  position_id: string;
  position: string;
  category: MandateType;
  is_board: boolean;
  pole: string;
}

/** A target-year mandate already in base (created earlier or by a previous run). */
export interface ExistingFutureMandate {
  mandate_id: string;
  member_id: string;
  position_id: string;
  position: string;
  pole: string;
}

export interface PendingStatusChange {
  member_id: string;
  target_status: MemberStatus;
  apply_on: string; // ISO date
}

export interface HandoverContextResponse {
  current_year: string;
  next_year: string;
  /** Day the next mandate year begins = day the planned statuses will be applied. */
  apply_on: string; // ISO date
  rows: HandoverRow[];
  existing_next: ExistingFutureMandate[];
  /** Members having ever held a board position: they leave as alumni, others disabled. */
  board_member_ids: string[];
  pending_status_changes: PendingStatusChange[];
}

/** UI state persisted server-side as the single shared draft (opaque for the API). */
export interface HandoverDraftPayload {
  /** Decision per current-year mandate id; absent = not treated yet. */
  decisions: Record<
    string,
    {
      decision: HandoverDecisionKind | null;
      position_id: string | null;
      planned_status: MemberStatus | null;
    }
  >;
  /** Rows added for members without a current mandate. */
  additions: {
    key: string;
    member_id: string | null;
    member_label: string | null;
    position_id: string | null;
    planned_status: MemberStatus;
  }[];
}

export interface HandoverDraft {
  target_year: string;
  payload: HandoverDraftPayload;
  completed_at: string | null;
  updated_at: string;
  updated_by: string | null;
  /** Qui l'a enregistré en dernier. Le brouillon est partagé : le reprendre, c'est reprendre
   *  le travail de quelqu'un. */
  updated_by_label: string | null;
  /** Verrou optimiste : renvoyée par le GET, portée par le PUT, incrémentée à chaque écriture. */
  version: number;
}

export interface HandoverDraftResponse {
  draft: HandoverDraft | null;
}

export interface HandoverDecisionIn {
  mandate_id: string;
  decision: HandoverDecisionKind;
  position_id: string | null;
  planned_status: MemberStatus;
}

export interface HandoverAdditionIn {
  member_id: string;
  position_id: string;
  planned_status: MemberStatus;
}

export interface HandoverPlanRequest {
  target_year: string;
  decisions: HandoverDecisionIn[];
  additions: HandoverAdditionIn[];
}

export interface HandoverPlanItem {
  member_id: string;
  member_label: string;
  email: string;
  kind: HandoverDecisionKind | "new";
  /** DB effect on the target year: create/update/skip a mandate, none for a departure. */
  action: "create" | "update" | "skip" | "none";
  position_id: string | null;
  position: string | null;
  pole: string | null;
  current_position: string | null;
  status_from: MemberStatus;
  status_to: MemberStatus;
  status_scheduled: boolean;
  errors: string[];
}

export interface HandoverCounts {
  total: number;
  kept: number;
  changed: number;
  departures: number;
  additions: number;
  to_disable: number;
  to_alumni: number;
  invalid: number;
}

export interface HandoverPreviewResponse {
  target_year: string;
  apply_on: string; // ISO date
  items: HandoverPlanItem[];
  counts: HandoverCounts;
  errors: string[];
  can_commit: boolean;
}

export interface HandoverCommitResponse {
  target_year: string;
  created: number;
  updated: number;
  skipped: number;
  departures: number;
  status_scheduled: number;
}

// --- CSV member import (« Importer des membres ») --------------------------------------

/**
 * The only decision left to the admin on a row: import it, or leave it out. Whether importing
 * it *creates* or *updates* is not a choice — it follows from the e-mail (see below).
 */
export type MemberImportMode = "import" | "skip";

/**
 * What the commit would do with the row — derived server-side from the e-mail, the member's
 * unique identifier: `update` when someone already carries it, `create` otherwise.
 * `unchanged` = that member already holds every value the file brings; `none` = blocking error.
 */
export type MemberImportAction = "create" | "update" | "unchanged" | "skip" | "none";

/** An ETIC Members field an imported row may fill. Served by the API so the CSV mapping,
 * the in-table validation and the sample file all derive from the spec the server enforces. */
export interface MemberImportFieldSpec {
  key: string;
  label: string;
  required: boolean;
  kind: "email" | "text" | "phone" | "date" | "enum";
  max_length: number | null;
  options: string[] | null;
  help: string | null;
  /** CSV headers auto-mapped to this field, in priority order (first non-empty cell wins). */
  csv_headers: string[];
}

/**
 * The two downloadable samples are different files on purpose: the Google one is the bulk-upload
 * template verbatim (so one file feeds Google *and* ETIC Members, minus the fields Google has no
 * column for), the ETIC one covers every importable field but is for ETIC Members only.
 */
export interface MemberImportSchemaResponse {
  fields: MemberImportFieldSpec[];
  max_rows: number;
  sample_headers: string[];
  sample_rows: string[][];
  etic_sample_headers: string[];
  etic_sample_rows: string[][];
}

/** UI state persisted server-side as the single shared draft (opaque for the API). */
export interface MemberImportDraftPayload {
  rows: MemberImportRowIn[];
  /** CSV headers mapped to an ETIC field: `{ "Mobile Phone": "phone" }`. */
  mapped_columns: Record<string, string>;
  /** CSV headers with no ETIC counterpart — kept so the resumed draft still lists them. */
  ignored_columns: string[];
}

export interface MemberImportDraft {
  file_name: string | null;
  /** Emptied once the import is committed: it held a copy of the recruits' personal data, which
   *  has no reason to outlive the members it created. Hence `Partial`. */
  payload: Partial<MemberImportDraftPayload>;
  completed_at: string | null;
  updated_at: string;
  updated_by: string | null;
  /** Who last saved it. The draft is shared: resuming one means resuming somebody's work. */
  updated_by_label: string | null;
  /** Verrou optimiste : renvoyée par le GET, portée par le PUT, incrémentée à chaque écriture. */
  version: number;
}

export interface MemberImportDraftResponse {
  draft: MemberImportDraft | null;
}

/** One row of the table, keyed by ETIC field name (the CSV mapping happens client-side). */
export interface MemberImportRowIn {
  key: string;
  mode: MemberImportMode;
  values: Record<string, string | null>;
}

export interface MemberImportPlanRequest {
  rows: MemberImportRowIn[];
  /** Echoed at commit time so the audit entry names the file the members actually came from,
   *  rather than whatever the stored draft last happened to hold. */
  file_name?: string | null;
}

/** The member a row collides with — shown before any decision is taken. */
export interface ExistingMemberBrief {
  id: string;
  label: string;
  email: string;
  status: MemberStatus;
  account_type: AccountType;
}

export interface FieldConflict {
  field: string;
  current: string | null;
  incoming: string | null;
}

export interface MemberImportRowOut {
  key: string;
  mode: MemberImportMode;
  action: MemberImportAction;
  /** Server-normalised values (phone in E.164, date in ISO): what would actually be written. */
  values: Record<string, string | null>;
  field_errors: Record<string, string>;
  errors: string[];
  existing: ExistingMemberBrief | null;
  conflicts: FieldConflict[];
}

export interface MemberImportCounts {
  total: number;
  to_create: number;
  to_update: number;
  unchanged: number;
  skipped: number;
  invalid: number;
  duplicates: number;
}

export interface MemberImportPreviewResponse {
  rows: MemberImportRowOut[];
  counts: MemberImportCounts;
  errors: string[];
  can_commit: boolean;
  /** ETIC fields the import will actually fill (at least one row carries a value). */
  filled_fields: string[];
}

export interface MemberImportCommitResponse {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  skipped_rows: { email: string | null; reason: string }[];
}
