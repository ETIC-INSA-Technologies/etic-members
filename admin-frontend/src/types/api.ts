/**
 * Façade de typage de l'API ETIC Members.
 *
 * Ce fichier ne DÉCLARE (presque) plus rien : il ré-exporte, sous les noms métier
 * utilisés par le front, les schémas générés depuis l'OpenAPI du backend
 * (`openapi.gen.ts`, produit par `npm run gen:api`, régénéré et vérifié en CI).
 *
 * Pourquoi une façade et pas un simple fichier généré posé à côté : tant que les
 * types restaient écrits à la main, un champ Pydantic renommé, ajouté ou supprimé
 * côté serveur compilait parfaitement côté front et ne se voyait qu'au runtime — en
 * `undefined`, ou en 422. En dérivant chaque type du généré, `tsc` devient le
 * détecteur de rupture de contrat : le champ disparu casse la compilation.
 *
 * Trois cas de figure, dans cet ordre de préférence :
 *   1. alias direct        — le schéma serveur convient tel quel ;
 *   2. `NarrowFields<…>`   — le schéma serveur convient mais sérialise une
 *                            énumération en `str` nu (voir plus bas) ;
 *   3. type local          — aucune contrepartie serveur, section dédiée en fin
 *                            de fichier.
 */
import type { components, operations } from "./openapi.gen";

type Schemas = components["schemas"];

/** Paramètres de requête (query string) déclarés par une opération du serveur. */
type Query<Op extends keyof operations> = NonNullable<
  operations[Op] extends { parameters: { query?: infer Q } } ? Q : never
>;

/**
 * Rend obligatoires, en profondeur, les champs qu'un schéma de RÉPONSE déclare
 * « optionnels » — et seulement ceux-là.
 *
 * Dans l'OpenAPI de FastAPI, `required` veut dire « sans valeur par défaut » : un champ
 * `first_name: str | None = None` sort en `first_name?: string | null`, alors que la
 * réponse le porte TOUJOURS (Pydantic sérialise tous les champs déclarés du modèle de
 * réponse ; aucune route lue par cette interface n'active `exclude_unset`/`exclude_none`
 * — seul `/ext/v1/sso/introspect`, réservé aux applications satellites, le fait).
 * Ce `?` est donc un faux optionnel qui contaminerait tout le front d'un `| undefined`
 * qui n'arrive jamais. On l'enlève ; le `| null`, lui, est bien réel et reste.
 *
 * À n'appliquer QU'AUX réponses : sur un corps de requête, l'optionnel est vrai (un PATCH
 * omet légitimement des champs).
 */
type Res<T> = T extends (infer U)[]
  ? Res<U>[]
  : T extends object
    ? { [K in keyof T]-?: Res<T[K]> }
    : T;

/**
 * Restreint certains champs d'un schéma généré à un type plus étroit.
 *
 * Le backend sérialise plusieurs listes contrôlées en `str` nu (statuts de membre hors
 * passation, catégories de poste, niveaux d'incident, cibles de sauvegarde…) : son
 * OpenAPI dit `string` là où seules quelques valeurs sont acceptées. Plutôt que de perdre
 * ces unions côté UI, on les réapplique ici — sans jamais mentir :
 *
 *   - `K extends keyof T ? T[K] : never` impose que le champ EXISTE réellement dans le
 *     schéma serveur : s'il est renommé ou supprimé, la contrainte vaut `never` et la
 *     compilation échoue ici même. La protection recherchée reste donc intacte ;
 *   - la contrainte impose aussi que le type resserré soit un sous-type du type serveur :
 *     impossible de « narrower » un `number` en union de chaînes.
 *
 * Le même mécanisme sert à propager un resserrement dans les conteneurs (`items`, `rows`,
 * `last_run`…), que le généré type avec le schéma large.
 */
type NarrowFields<T, N extends { [K in keyof N]: K extends keyof T ? T[K] : never }> = Omit<
  T,
  keyof N
> &
  N;

// Listes contrôlées
//
// Celles que le backend déclare vraiment (Literal Pydantic → enum OpenAPI) sont
// DÉRIVÉES : elles suivront automatiquement toute valeur ajoutée côté serveur.
// Celles qu'il sérialise en `str` nu sont écrites à la main, et signalées comme
// telles : l'OpenAPI ne les contraint pas, seul le service/la base le fait.

/** Dérivé : le backend déclare bien `Literal["active", "alumni", "disabled"]`. */
export type MemberStatus = Schemas["HandoverDecisionIn"]["planned_status"];

/** Dérivé : `Literal["keep", "change", "leave"]` côté serveur. */
export type HandoverDecisionKind = Schemas["HandoverDecisionIn"]["decision"];

/** Dérivé : `Literal["import", "skip"]` côté serveur. */
export type MemberImportMode = Schemas["MemberImportRowOut"]["mode"];

/** Dérivé : `Literal["create", "update", "unchanged", "skip", "none"]` côté serveur. */
export type MemberImportAction = Schemas["MemberImportRowOut"]["action"];

/**
 * NON déclaré par l'OpenAPI (`account_type: str` côté Pydantic) : liste contrôlée
 * seulement par le service et la base. Un membre est soit une personne, soit un
 * compte fonctionnel (ex. responsable.dsi@etic-insa.com), sans mandat ni bulletin.
 */
export type AccountType = "person" | "functional";

/**
 * NON déclaré par l'OpenAPI (`gender: str` côté Pydantic) : liste contrôlée par le
 * service et la base. Codes techniques en base, « M » / « Mme » à l'affichage
 * (`GENDER_LABELS`). Propre aux personnes : NULL sur un compte fonctionnel.
 */
export type Gender = "male" | "female";

/** NON déclaré par l'OpenAPI (`category: str` côté Pydantic). */
export type MandateType =
  | "president"
  | "secretary_general"
  | "treasurer"
  | "board"
  | "member"
  | "other";

/** NON déclaré par l'OpenAPI (`level: str` côté Pydantic). */
export type ServerEventLevel = "warning" | "error" | "critical";

/** NON déclaré par l'OpenAPI (`target: str`). Ce que « Sauvegarder maintenant » force. */
export type BackupTarget = "database" | "media";

/** NON déclaré par l'OpenAPI (`status: str` côté Pydantic). */
export type BackupRunStatus = "pending" | "running" | "success" | "failed";

/** NON déclaré par l'OpenAPI (`kind: str` côté Pydantic). */
export type StoredFileKind = "photo" | "membership_form";

/** NON déclaré par l'OpenAPI (`status: str`).
 *  referenced = pointé par une ligne membre ; orphan = sera purgé ; temp = écriture en cours. */
export type StoredFileStatus = "referenced" | "orphan" | "temp";

/** Sens de tri : simple `str` côté serveur, jamais énuméré. */
export type SortDir = "asc" | "desc";

/** Plafond de saisie de la note libre d'une fiche membre : repère CLIENT (attribut `maxLength`
 *  du textarea), aligné sur le défaut serveur. L'autorité reste le backend, où la limite est
 *  réglable dans le `.env` (`NOTES_MAX_LENGTH`, défaut 800) et vérifiée à la validation (422,
 *  affiché tel quel). Abaisser la valeur côté serveur ne casse rien ici : la saisie plus longue
 *  est simplement refusée au moment de l'enregistrement. */
export const NOTES_MAX_LENGTH = 800;

export const GENDER_LABELS: Record<Gender, string> = {
  male: "M",
  female: "Mme",
};

export const GENDER_OPTIONS: { value: Gender; label: string }[] = (
  Object.keys(GENDER_LABELS) as Gender[]
).map((value) => ({ value, label: GENDER_LABELS[value] }));

/** Le code que la base stocke (« active ») n'est jamais ce qu'on montre (« Actif »). Ces libellés
 * vivaient dans <StatusBadge>, donc hors d'atteinte de tout ce qui affiche un statut sans badge —
 * l'import, notamment, y laissait passer le code brut. */
export const MEMBER_STATUS_LABELS: Record<MemberStatus, string> = {
  active: "Actif",
  alumni: "Alumni",
  disabled: "Désactivé",
};

export const MEMBER_STATUS_OPTIONS: { value: MemberStatus; label: string }[] = (
  Object.keys(MEMBER_STATUS_LABELS) as MemberStatus[]
).map((value) => ({ value, label: MEMBER_STATUS_LABELS[value] }));

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  person: "Personne",
  functional: "Compte fonctionnel",
};

export const ACCOUNT_TYPE_OPTIONS: { value: AccountType; label: string }[] = (
  Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]
).map((value) => ({ value, label: ACCOUNT_TYPE_LABELS[value] }));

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

/** Libellé humain d'une catégorie de poste (les catégories de poste et les types de mandat
 * partagent la même liste contrôlée). */
export function positionCategoryLabel(type: string): string {
  return MANDATE_TYPE_LABELS[type as MandateType] ?? type;
}

// /me

/**
 * Données personnelles du membre connecté. `null` dans `MeResponse` lorsque le membre n'a
 * pas `eticmembers.profile.read` : le serveur ne renvoie alors pas ces champs du tout, la
 * limite n'est donc pas un simple masquage d'interface.
 */
export type MeProfile = NarrowFields<Res<Schemas["MeProfile"]>, { gender: Gender | null }>;

export type MeResponse = NarrowFields<
  Res<Schemas["MeResponse"]>,
  { account_type: AccountType; status: MemberStatus; profile: MeProfile | null }
>;

/**
 * Corps de `PATCH /me`. Volontairement étroit : le serveur ne laisse un membre
 * modifier que ces champs sur lui-même (`services.members.SELF_EDITABLE_FIELDS`).
 * La photo passe par les endpoints fichiers dédiés, pas par ici.
 */
export type MeUpdateRequest = NarrowFields<Schemas["MeUpdate"], { gender?: Gender | null }>;

/**
 * Préférences d'interface du compte (`PATCH /me/preferences`) : ouvertes à tout membre
 * authentifié, sans permission — ce ne sont pas des données de profil.
 */
export type MePreferences = Res<Schemas["MePreferences"]>;
export type ThemePreference = MePreferences["theme"];
export type MePreferencesUpdateRequest = Schemas["MePreferencesUpdate"];

export type GroupBrief = Res<Schemas["GroupBrief"]>;
export type MeGroupsResponse = Res<Schemas["MeGroupsResponse"]>;
export type MePermissionsResponse = Res<Schemas["MePermissionsResponse"]>;

export type AuthzCheckRequest = Schemas["AuthzCheckRequest"];
export type AuthzCheckResponse = Res<Schemas["AuthzCheckResponse"]>;

// Membres

/** Ligne de la liste des membres (`MemberListItem` côté serveur). */
export type Member = NarrowFields<
  Res<Schemas["MemberListItem"]>,
  { status: MemberStatus; account_type: AccountType; gender: Gender | null }
>;

export type Mandate = NarrowFields<Res<Schemas["MandateBrief"]>, { category: MandateType }>;

/** Groupe détenu parce qu'on occupe un poste sur le mandat courant. */
export type InheritedGroup = Res<Schemas["InheritedGroupBrief"]>;

export type MemberDetail = NarrowFields<
  Res<Schemas["MemberDetail"]>,
  {
    status: MemberStatus;
    account_type: AccountType;
    gender: Gender | null;
    inherited_groups: InheritedGroup[];
    mandates: Mandate[];
  }
>;

export type PaginatedMembers = NarrowFields<
  Res<Schemas["Paginated_MemberListItem_"]>,
  { items: Member[] }
>;

export type MemberCreateRequest = NarrowFields<
  Schemas["MemberCreate"],
  { status?: MemberStatus | null; account_type?: AccountType | null; gender?: Gender | null }
>;

export type MemberUpdateRequest = NarrowFields<
  Schemas["MemberUpdate"],
  { status?: MemberStatus | null; account_type?: AccountType | null; gender?: Gender | null }
>;

/** Suppression groupée de membres : nombre de comptes effectivement supprimés. */
export type MemberBulkDeleteResponse = Res<Schemas["MemberBulkDeleteOut"]>;
/** Filtres de la liste, pour viser tous ses membres (toutes pages) d'un coup. */
export type MemberBulkFilters = NarrowFields<
  Schemas["MemberBulkFilters"],
  { account_type: AccountType; status?: MemberStatus | null }
>;
/** Action groupée : supprimer, désactiver ou réactiver. */
export type MemberBulkAction = Schemas["MemberMatchingPreviewIn"]["action"];
/** Statut posé par un changement groupé : jamais « alumni ». */
export type MemberBulkStatus = Schemas["MemberBulkStatusIn"]["status"];
/** Ce qu'une action par filtres changerait : `affected` est le nombre exact. */
export type MemberMatchingPreview = Res<Schemas["MemberMatchingPreview"]>;
/** Changement de statut groupé : nombre de comptes qui ont changé de statut. */
export type MemberBulkStatusResponse = Res<Schemas["MemberBulkStatusOut"]>;

export type MemberDisableResponse = NarrowFields<
  Res<Schemas["MemberDisableResponse"]>,
  { status: MemberStatus }
>;

/** Membre en bref (liste des membres d'un groupe). */
export type MemberBrief = NarrowFields<Res<Schemas["MemberBrief"]>, { status: MemberStatus }>;
export type GroupMembersResponse = NarrowFields<
  Res<Schemas["GroupMembersResponse"]>,
  { items: MemberBrief[] }
>;

export type MemberGroupAssignRequest = Schemas["GroupAssignRequest"];
export type MemberGroupAssignResponse = Res<Schemas["GroupAssignResponse"]>;
export type MemberGroupRemoveResponse = Res<Schemas["GroupRemoveResponse"]>;

export type MembersListParams = NarrowFields<
  Query<"list_members_api_v1_members_get">,
  {
    // "" = filtre neutre côté UI ; le client omet les valeurs vides avant l'envoi.
    status?: MemberStatus | "" | null;
    account_type?: AccountType | "" | null;
    sort_dir?: SortDir;
  }
>;

// Fichiers membres (photo, bulletin d'adhésion)

export type FileUploadResponse = Res<Schemas["FileUploadResponse"]>;
export type OkResponse = Res<Schemas["OkResponse"]>;

// Groupes

export type Group = Res<Schemas["GroupResponse"]>;
export type GroupsListResponse = Res<Schemas["GroupListResponse"]>;
export type GroupCreateRequest = Schemas["GroupCreate"];
export type GroupUpdateRequest = Schemas["GroupUpdate"];
export type GroupDeleteResponse = Res<Schemas["GroupDeleteResponse"]>;

// Permissions

export type Permission = Res<Schemas["PermissionResponse"]>;
/** Permission en bref : ce que rend `GET /groups/{id}/permissions` (id/code/nom seulement). */
export type PermissionBrief = Res<Schemas["PermissionBrief"]>;
export type PermissionsListResponse = Res<Schemas["PermissionListResponse"]>;
export type PermissionCreateRequest = Schemas["PermissionCreate"];
export type PermissionUpdateRequest = Schemas["PermissionUpdate"];
export type PermissionDeleteResponse = Res<Schemas["PermissionDeleteResponse"]>;

/** Préfixes d'application valides pour les codes de permission
 *  (eticmembers + codes des applications déclarées). */
export type PermissionPrefixesResponse = Res<Schemas["PermissionPrefixesResponse"]>;

export type PermissionsListParams = Query<"list_permissions_api_v1_permissions_get">;

export type GroupPermissionAssignRequest = Schemas["GroupPermissionAttach"];
export type GroupPermissionAssignResponse = Res<Schemas["GroupPermissionAssignResponse"]>;
export type GroupPermissionRemoveResponse = Res<Schemas["GroupPermissionRemoveResponse"]>;
export type GroupPermissionsResponse = Res<Schemas["GroupPermissionsResponse"]>;

// Session (échange du code Google contre un jeton de session ETIC)

export type SessionTokenResponse = Res<Schemas["SessionTokenResponse"]>;
/** Compte connecté dans ce navigateur, tel que le choix de compte du SSO l'affiche. */
export type SsoAccount = Res<Schemas["SsoAccount"]>;

// Applications satellites

export type Application = Res<Schemas["ApplicationResponse"]>;
export type ApplicationsListResponse = Res<Schemas["ApplicationListResponse"]>;
export type ApplicationCreateRequest = Schemas["ApplicationCreate"];
export type ApplicationUpdateRequest = Schemas["ApplicationUpdate"];
/** Création et rotation rendent le secret en clair — une seule fois. */
export type ApplicationCreatedResponse = Res<Schemas["ApplicationCreatedResponse"]>;
/** Droits d'une application : `items` rattachés (scopes), `own` acquis par son préfixe. */
export type ApplicationPermissionItem = Res<Schemas["ApplicationPermissionItem"]>;
export type ApplicationPermissionsResponse = Res<Schemas["ApplicationPermissionsResponse"]>;
export type ApplicationPermissionActionResponse = Res<Schemas["ApplicationPermissionActionResponse"]>;

// Mandat

export type CurrentPresidentResponse = Res<Schemas["CurrentPresidentResponse"]>;

export type BoardMember = NarrowFields<Res<Schemas["BoardMemberItem"]>, { category: MandateType }>;
export type CurrentBoardResponse = NarrowFields<
  Res<Schemas["CurrentBoardResponse"]>,
  { items: BoardMember[] }
>;

export type Officer = NarrowFields<Res<Schemas["OfficerItem"]>, { category: MandateType }>;
export type CurrentOfficersResponse = NarrowFields<
  Res<Schemas["CurrentOfficersResponse"]>,
  {
    president: Officer | null;
    treasurer: Officer | null;
    secretary_general: Officer | null;
  }
>;

export type MandateListItem = NarrowFields<
  Res<Schemas["MandateListItem"]>,
  { category: MandateType }
>;
export type MandateListResponse = NarrowFields<
  Res<Schemas["MandateListResponse"]>,
  { items: MandateListItem[] }
>;

/** Ce que rendent POST/PATCH /mandate/mandates : la ligne brute, sans les champs
 *  dénormalisés (nom, e-mail, libellé du poste) de la liste. */
export type MandateOut = Res<Schemas["MandateOut"]>;

export type MandateYearsResponse = Res<Schemas["MandateYearsResponse"]>;
export type MandateCreateRequest = Schemas["MandateCreate"];
export type MandateUpdateRequest = Schemas["MandateUpdate"];

// Pôles

export type Pole = Res<Schemas["PoleOut"]>;
export type PolesListResponse = Res<Schemas["PoleListResponse"]>;
export type PoleCreateRequest = Schemas["PoleCreate"];
export type PoleUpdateRequest = Schemas["PoleUpdate"];

// Postes

export type Position = NarrowFields<Res<Schemas["PositionOut"]>, { category: MandateType }>;
export type PositionsListResponse = NarrowFields<
  Res<Schemas["PositionListResponse"]>,
  { items: Position[] }
>;
export type PositionCreateRequest = NarrowFields<
  Schemas["PositionCreate"],
  { category: MandateType }
>;
export type PositionUpdateRequest = NarrowFields<
  Schemas["PositionUpdate"],
  { category: MandateType }
>;

// Logs d'audit

export type LogEntry = Res<Schemas["LogOut"]>;
export type PaginatedLogs = Res<Schemas["Paginated_LogOut_"]>;
export type LogFacets = Res<Schemas["LogFacets"]>;
export type LogsListParams = Query<"list_logs_api_v1_audit_logs_get">;

// Gestion serveur : incidents

export type ServerEvent = NarrowFields<Res<Schemas["ServerEventOut"]>, { level: ServerEventLevel }>;
export type PaginatedServerEvents = NarrowFields<
  Res<Schemas["Paginated_ServerEventOut_"]>,
  { items: ServerEvent[] }
>;
export type ServerEventsListParams = NarrowFields<
  Query<"list_server_events_api_v1_system_events_get">,
  { level?: ServerEventLevel | null }
>;
export type ServerEventBulkResolveOut = Res<Schemas["ServerEventBulkResolveOut"]>;

// Gestion serveur : métriques

export type DiskMetrics = Res<Schemas["DiskMetrics"]>;
export type SystemMetrics = Res<Schemas["SystemMetricsOut"]>;
export type CpuHistory = Res<Schemas["CpuHistoryOut"]>;
export type CpuHistoryPoint = Res<Schemas["CpuHistoryPoint"]>;

// Gestion serveur : inventaire des sauvegardes (lu depuis le bucket S3 — le seul lieu
// où une sauvegarde existe)

/** Un dump de base (ou des globals) dans le bucket : chiffré, complet s'il a son manifeste. */
export type BackupArtifact = Res<Schemas["BackupArtifactOut"]>;

/**
 * Une sauvegarde forcée. C'est le service de sauvegarde qui l'exécute, pas l'API :
 * la requête rend un run `pending` dont le statut passe ensuite
 * pending -> running -> success | failed en quelques secondes.
 */
export type BackupRun = NarrowFields<
  Res<Schemas["BackupRunOut"]>,
  { target: BackupTarget; status: BackupRunStatus }
>;

/** Fraîcheur d'UNE base de l'instance ETIC Data (ou de la pseudo-base "globals"). */
export type DbDatabaseBackups = Res<Schemas["DbDatabaseBackupsOut"]>;

export type DbBackupsInfo = NarrowFields<
  Res<Schemas["DbBackupsOut"]>,
  { last_run: BackupRun | null }
>;
/** Une archive média : image complète de MEDIA_ROOT à un instant (tar.gz chiffré). */
export type MediaArchive = Res<Schemas["MediaArchiveOut"]>;
export type MediaBackupsInfo = NarrowFields<
  Res<Schemas["MediaBackupsOut"]>,
  { last_run: BackupRun | null }
>;
/** Objet du bucket étranger à la disposition : montré, jamais compté ni élagué. */
export type ForeignObject = Res<Schemas["ForeignObjectOut"]>;
/** Le stockage lui-même (bucket S3 OVH) : configuration, joignabilité, contenu. */
export type BackupStorageInfo = Res<Schemas["BackupStorageOut"]>;
export type BackupsOverview = NarrowFields<
  Res<Schemas["BackupsOverviewOut"]>,
  { database: DbBackupsInfo; media: MediaBackupsInfo }
>;

// Gestion serveur : stockage média interne

export type StoredFile = NarrowFields<
  Res<Schemas["StoredFileOut"]>,
  {
    kind: StoredFileKind;
    status: StoredFileStatus;
    member_account_type: AccountType | null;
  }
>;
export type StorageKindStats = Res<Schemas["StorageKindStats"]>;
export type StorageOverview = NarrowFields<
  Res<Schemas["StorageOverviewOut"]>,
  { files: StoredFile[] }
>;
export type StorageBulkDeleteOut = Res<Schemas["StorageBulkDeleteOut"]>;
/** Désignation d'un fichier stocké dans un envoi de suppression groupée. */
export type StorageFileRef = NarrowFields<Schemas["StorageFileRef"], { kind: StoredFileKind }>;

// Paramètres de l'application

export type AppSettingsValues = Res<Schemas["SettingsValues"]>;
/** Les valeurs vives + les défauts du .env pour les mêmes champs, affichés en indice. */
export type AppSettings = Res<Schemas["SettingsOut"]>;
export type AppSettingsUpdate = Schemas["SettingsUpdate"];

// Passation annuelle de mandat

/** Un mandat de l'année courante : la moitié « référence », en lecture seule, du tableau. */
export type HandoverRow = NarrowFields<Res<Schemas["HandoverRow"]>, { category: MandateType }>;

/** Un mandat de l'année cible déjà en base (créé plus tôt, ou par un passage précédent). */
export type ExistingFutureMandate = Res<Schemas["ExistingFutureMandate"]>;

export type PendingStatusChange = Res<Schemas["PendingStatusChangeOut"]>;

export type HandoverContextResponse = NarrowFields<
  Res<Schemas["HandoverContextResponse"]>,
  { rows: HandoverRow[] }
>;

/** Porte `version` (verrou optimiste) et `updated_by_label` : tous deux dérivés du serveur. */
export type HandoverDraft = NarrowFields<
  Res<Schemas["HandoverDraftOut"]>,
  { payload: HandoverDraftPayload }
>;
export type HandoverDraftResponse = NarrowFields<
  Res<Schemas["HandoverDraftResponse"]>,
  { draft: HandoverDraft | null }
>;

export type HandoverDecisionIn = Schemas["HandoverDecisionIn"];
export type HandoverAdditionIn = Schemas["HandoverAdditionIn"];
export type HandoverPlanRequest = Schemas["HandoverPlanRequest"];
export type HandoverPlanItem = Res<Schemas["HandoverPlanItemOut"]>;
export type HandoverCounts = Res<Schemas["HandoverCounts"]>;
export type HandoverPreviewResponse = Res<Schemas["HandoverPreviewResponse"]>;
export type HandoverCommitResponse = Res<Schemas["HandoverCommitResponse"]>;

// Import CSV de membres

/** Un champ ETIC qu'une ligne importée peut remplir. Servi par l'API pour que le mapping
 *  CSV, la validation dans le tableau et le fichier d'exemple dérivent tous de la spec
 *  que le serveur applique. */
export type MemberImportFieldSpec = Res<Schemas["MemberImportFieldSpec"]>;

/** Les deux exemples téléchargeables sont deux fichiers distincts à dessein : celui de Google
 *  est le gabarit d'import en masse verbatim, celui d'ETIC couvre tous les champs importables. */
export type MemberImportSchemaResponse = Res<Schemas["MemberImportSchemaResponse"]>;

/** Porte `version` (verrou optimiste) et `updated_by_label` : tous deux dérivés du serveur. */
export type MemberImportDraft = NarrowFields<
  Res<Schemas["MemberImportDraftOut"]>,
  { payload: Partial<MemberImportDraftPayload> }
>;
export type MemberImportDraftResponse = NarrowFields<
  Res<Schemas["MemberImportDraftResponse"]>,
  { draft: MemberImportDraft | null }
>;

/**
 * Une ligne du tableau, clé = nom du champ ETIC (le mapping CSV se fait côté client).
 *
 * `Res<>` alors que c'est un corps de REQUÊTE : côté serveur `mode` et `values` ont une
 * valeur par défaut, donc l'OpenAPI les dit optionnels. Mais le front les remplit toujours
 * (il construit chaque ligne depuis le CSV), et il RELIT ces lignes depuis le brouillon.
 * Resserrer une entrée qu'on émet soi-même ne peut jamais produire un `undefined` au
 * runtime : c'est un durcissement côté front, pas une affirmation sur le serveur.
 */
export type MemberImportRowIn = Res<Schemas["MemberImportRowIn"]>;

/** Corps de `POST /members/import/validate`. */
export type MemberImportPlanRequest = Schemas["MemberImportPlanRequest"];

/**
 * Corps de `POST /members/import/commit` — DISTINCT de celui de `/validate`.
 *
 * Chaque ligne y rejoue l'action que `/validate` avait annoncée (`expected_action`) : le
 * commit re-dérive le plan depuis la base vive, et refuse (409 `plan_changed`) si un membre
 * créé entre-temps transformerait une création confirmée en mise à jour silencieuse.
 */
export type MemberImportCommitRowIn = Res<Schemas["MemberImportCommitRowIn"]>;
export type MemberImportCommitRequest = NarrowFields<
  Schemas["MemberImportCommitRequest"],
  { rows?: MemberImportCommitRowIn[] }
>;

/** Le membre avec lequel une ligne entre en collision — montré avant toute décision. */
export type ExistingMemberBrief = NarrowFields<
  Res<Schemas["ExistingMemberBrief"]>,
  { status: MemberStatus; account_type: AccountType }
>;

export type FieldConflict = Res<Schemas["FieldConflict"]>;

export type MemberImportRowOut = NarrowFields<
  Res<Schemas["MemberImportRowOut"]>,
  { existing: ExistingMemberBrief | null }
>;

export type MemberImportCounts = Res<Schemas["MemberImportCounts"]>;
export type MemberImportPreviewResponse = NarrowFields<
  Res<Schemas["MemberImportPreviewResponse"]>,
  { rows: MemberImportRowOut[] }
>;
export type MemberImportCommitResponse = Res<Schemas["MemberImportCommitResponse"]>;
export type SkippedRow = Res<Schemas["SkippedRowOut"]>;
/** Motif d'exclusion d'une ligne : un code, dont le libellé appartient à l'UI. */
export type SkippedReason = SkippedRow["reason"];

// ===========================================================================
// Types locaux, sans contrepartie serveur
//
// Rien à générer ici : ces formes n'existent dans aucun schéma OpenAPI. Les aliaser sur un
// schéma « qui ressemble » produirait un type qui compile et qui ment — exactement ce que
// cette façade cherche à éliminer.
// ===========================================================================

/**
 * Codes d'erreur 409 des utilitaires à brouillon (import CSV, passation). Les trois disent la
 * même chose sous trois angles : ce que l'écran affiche n'est plus ce que le serveur détient.
 *
 * Types locaux, sans contrepartie serveur : les corps d'erreur ne sont pas modélisés dans
 * l'OpenAPI, donc ni ces codes ni la forme de leur `details` ne peuvent en être dérivés. Ils
 * restent le point de contact NON couvert par le typecheck — c'est assumé, et c'est aussi
 * pourquoi le backend les couvre, lui, par des tests.
 */
export const DRAFT_CONFLICT = "draft_conflict"; // quelqu'un d'autre a écrit depuis notre lecture
export const DRAFT_COMPLETED = "draft_completed"; // le brouillon a déjà été commité
export const PLAN_CHANGED = "plan_changed"; // le plan validé ne correspond plus à la base

/** `details` d'un 409 `draft_conflict`. Type local : voir ci-dessus. */
export interface DraftConflictDetails {
  current_version: number;
  updated_by_label: string | null;
}

/**
 * Type local, sans contrepartie serveur : le brouillon de passation est un `dict` OPAQUE pour
 * l'API (`payload: dict[str, Any]`, aucune propriété déclarée). Le serveur le stocke et le rend
 * tel quel sans jamais le lire — sa forme est donc une pure convention du front, et rien côté
 * backend ne pourrait la valider.
 *
 * (Déclaré en `type` et non `interface` : seul un alias de type obtient la signature d'index
 * implicite qui le rend assignable au `Record<string, unknown>` du généré.)
 */
export type HandoverDraftPayload = {
  /** Décision par mandat de l'année courante ; absent = pas encore traité. */
  decisions: Record<
    string,
    {
      decision: HandoverDecisionKind | null;
      position_id: string | null;
      planned_status: MemberStatus | null;
    }
  >;
  /** Lignes ajoutées pour des membres sans mandat courant. */
  additions: {
    key: string;
    member_id: string | null;
    member_label: string | null;
    position_id: string | null;
    planned_status: MemberStatus;
  }[];
};

/**
 * Type local, sans contrepartie serveur : même raison que ci-dessus, le brouillon d'import est
 * un `dict` opaque côté API.
 */
export type MemberImportDraftPayload = {
  rows: MemberImportRowIn[];
  /** En-têtes CSV mappés vers un champ ETIC : `{ "Mobile Phone": "phone" }`. */
  mapped_columns: Record<string, string>;
  /** En-têtes CSV sans contrepartie ETIC — conservés pour que le brouillon repris les liste. */
  ignored_columns: string[];
};
