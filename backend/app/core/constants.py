"""Low-level shared constants (no dependencies, safe to import anywhere)."""

from __future__ import annotations

# Placeholder prefix for a member's ``google_sub`` before it is linked to a real Google
# account. Such a member is relinked to its real ``sub`` on first login, matching on the
# verified email (see app.auth.deps._try_bootstrap_relink). Used by the seed script and by
# members created from the admin UI with only an email.
BOOTSTRAP_SUB_PREFIX = "bootstrap:"
