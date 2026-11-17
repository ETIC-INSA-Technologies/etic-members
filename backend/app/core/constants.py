"""Low-level shared constants (no dependencies, safe to import anywhere)."""

from __future__ import annotations

# Placeholder prefix for a member's ``google_sub`` before it is linked to a real Google
# account. Such a member is relinked to its real ``sub`` on first login, matching on the
# verified email (see app.auth.deps._try_bootstrap_relink). Used by the seed script and by
# members created from the admin UI with only an email.
BOOTSTRAP_SUB_PREFIX = "bootstrap:"

# Wildcard permission code. A member holding it (via any group) is a *superadministrateur*
# and passes every permission check — including the system-override guard used to add or
# remove the "critique" (``is_system``) tag on groups/permissions. Seeded on the
# ``superadministrateur`` group (see seeds/seed_rbac.py).
WILDCARD_PERMISSION = "*"

# Code name of the central ETIC Members application itself. Every permission code is
# prefixed by the code of the application it belongs to ("{app_code}.…"): satellite apps
# use their ``applications.code``, and ETIC Members' own permissions use this prefix
# (e.g. ``eticmembers.members.read``).
ETIC_MEMBERS_APP_CODE = "eticmembers"

# Code of the group that carries the wildcard permission.
SUPERADMIN_GROUP_CODE = "superadministrateur"

# Group codes the application cannot function without. Only the superadministrateur group
# qualifies: it is the sole seeded group, carries the wildcard, and is how the bootstrap
# admin (and any future rescue) gets full access. Core groups are not deletable, keep
# their "critique" tag, and cannot lose the wildcard permission — even for a
# superadministrateur (services/groups.py enforces all three).
CORE_GROUP_CODES: frozenset[str] = frozenset({SUPERADMIN_GROUP_CODE})

# Permission codes hardcoded in the application (route guards, services, admin UI).
# Deleting one — or removing its "critique" tag and then deleting it — would 403 every
# endpoint it protects, so these are *core* permissions: not deletable and permanently
# ``is_system=true``, even for a superadministrateur (services/permissions.py enforces
# both, the seed re-asserts the tag on every run). Any code referenced by
# ``require_permission(...)`` / ``rbac.has_permission(...)`` must appear here.
CORE_PERMISSION_CODES: frozenset[str] = frozenset(
    {
        WILDCARD_PERMISSION,
        "eticmembers.critical.manage",  # rbac.SYSTEM_OVERRIDE_PERMISSION
        "eticmembers.profile.read",
        "eticmembers.profile.update",
        "eticmembers.members.read",
        "eticmembers.members.manage",
        "eticmembers.org.read",
        "eticmembers.org.manage",
        "eticmembers.access.manage",
        "eticmembers.settings.manage",
        "eticmembers.system.manage",
        # Annuaire externe (/api/ext/v1/directory) : scopes d'application, attachés aux
        # applications satellites via application_permissions — jamais à des groupes de
        # membres. `read` couvre identité, postes et identifiants techniques ;
        # `contact` ouvre en plus l'e-mail et le téléphone.
        "eticmembers.directory.read",
        "eticmembers.directory.contact",
        # `photo` ouvre le champ `has_photo` et le téléchargement de la photo de profil
        # (GET /api/ext/v1/directory/members/{id}/photo) : documents générés qui la portent.
        "eticmembers.directory.photo",
        # Lecture des droits d'un membre par une application (/api/ext/v1/authz) : scope
        # d'application, attaché aux applications satellites via application_permissions —
        # jamais à des groupes de membres. Permet à un satellite d'obtenir les permissions
        # d'un membre qu'il identifie déjà, sans jeton utilisateur (requête relayée par un
        # tiers : carte CRM, webhook…). Les codes rendus restent bornés au périmètre de
        # l'application appelante (rbac.effective_permissions_for_app).
        "eticmembers.authz.read",
        # Inscription de l'identifiant HubSpot d'un membre PAR LUI-MÊME via une application
        # (PATCH /api/ext/v1/me) : scope d'application, attaché aux applications satellites —
        # jamais à des groupes. Le membre prouve qui il est (jeton utilisateur SSO), le scope
        # prouve que l'application est autorisée à relayer une identité HubSpot. Aucune route
        # n'écrit ce champ avec les seuls identifiants d'application : ce serait une escalade
        # (celui qui contrôle la clé de rapprochement contrôle l'attribution des droits CRM).
        "eticmembers.directory.link",
    }
)

# Controlled list of position categories (cahier §8.7). The category is the stable,
# machine-readable class of an official function ("poste"); it lives on the ``positions``
# table (``positions.category``) and the mapped value is its default human label. Kept under
# the historical name ``MANDATE_TYPE_LABELS`` because it is still the mandate's controlled
# category, now reached through the position.
MANDATE_TYPE_LABELS: dict[str, str] = {
    "president": "Président",
    "secretary_general": "Secrétaire général",
    "treasurer": "Trésorier",
    "board": "Conseil d'administration",
    "member": "Membre",
    "other": "Autre",
}

# Officer roles that may have at most one holder per mandate year.
MANDATE_OFFICER_TYPES: frozenset[str] = frozenset({"president", "secretary_general", "treasurer"})

# Categories whose holder sits on the board (Conseil d'administration). Used to derive the
# hidden ``positions.is_board`` flag: Président, Secrétaire général, Trésorier or Conseil
# d'administration are board members; every other category is not.
BOARD_CATEGORIES: frozenset[str] = frozenset(
    {"president", "secretary_general", "treasurer", "board"}
)

# Bounds of the "first mandate year" setting (``mandate_start_year``): the earliest year
# the mandate-year dropdown may start from. Shared by the settings schema (fast 422 on the
# request shape) and the settings service (authoritative validation).
MIN_MANDATE_YEAR = 2000
MAX_MANDATE_YEAR = 2100
