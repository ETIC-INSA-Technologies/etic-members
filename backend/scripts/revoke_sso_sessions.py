"""Revoke EVERY satellite SSO session at once (all refresh-token families).

Rotating INTERNAL_JWT_SECRET only kills the access tokens in flight (<= 1 hour): the
refresh-token families are random values hashed in the database, not signed, so a satellite
simply refreshes and carries on. This script is the actual kill switch — after it, every
satellite user has to go through the SSO flow again (their ETIC Members session is untouched).

Usage (from backend/, inside the api container or with DATABASE_URL set):
    python scripts/revoke_sso_sessions.py --yes
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "backend"))

from app.core.db import SessionLocal  # noqa: E402
from app.services import sso  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--yes",
        action="store_true",
        help="Confirme la révocation : sans ce drapeau, rien n'est fait.",
    )
    args = parser.parse_args()

    if not args.yes:
        print(
            "Aucune session révoquée. Relancez avec --yes pour déconnecter TOUS les "
            "utilisateurs de TOUTES les applications satellites."
        )
        return 2

    with SessionLocal() as db:
        revoked = sso.revoke_all_refresh_tokens(db)
        db.commit()
    print(f"{revoked} famille(s) de jetons de rafraîchissement révoquée(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
