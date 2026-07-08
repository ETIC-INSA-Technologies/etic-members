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
MANDATE_OFFICER_TYPES: frozenset[str] = frozenset(
    {"president", "secretary_general", "treasurer"}
)

# Categories whose holder sits on the board (Conseil d'administration). Used to derive the
# hidden ``positions.is_board`` flag: Président, Secrétaire général, Trésorier or Conseil
# d'administration are board members; every other category is not.
BOARD_CATEGORIES: frozenset[str] = frozenset(
    {"president", "secretary_general", "treasurer", "board"}
)
