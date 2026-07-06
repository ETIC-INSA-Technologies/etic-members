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

# Code of the group that carries the wildcard permission.
SUPERADMIN_GROUP_CODE = "superadministrateur"
