"""Reaper média : supprime définitivement les fichiers que la base ne référence plus.

Les photos de profil et les bulletins d'adhésion vivent sur le système de fichiers sous
``settings.MEDIA_ROOT`` (cf. ``services/files.py``). Chaque fichier est nommé d'après l'id du
membre, donc *remplacer* une photo réécrit le même chemin et n'accumule rien. Des fichiers
deviennent orphelins quand la ligne qui les référençait disparaît ou que la référence est
effacée — membre purgé, ``profile_picture_url`` / ``membership_form_url`` remis à ``NULL`` — ou
quand un upload est abandonné (fichier temporaire).

Ce module calcule l'ensemble exact des fichiers que la base pointe encore et supprime le reste.

DANGER STRUCTUREL (et raison d'être des garde-fous ci-dessous). Une suppression « par différence
avec la base » traite toute base *vide ou incomplète* comme la preuve que TOUT le stock est
orphelin. Scénario réel : le volume Postgres est perdu ou recréé (redéploiement mal configuré,
restauration, mauvaise ``DATABASE_URL``) → l'API migre et re-seede une base **vide et valide** →
le volume média, lui, a survécu avec ses centaines de photos et bulletins → au cycle suivant, le
reaper les supprimait *tous*, définitivement. Et comme il tourne AVANT l'archive de sauvegarde,
la destruction aurait ensuite été archivée comme l'état « normal » du stock.

Trois garde-fous, tous en « refus global » (on ne supprime RIEN, on sort en code 2) :
1. **Sentinelle de volume** : la racine média doit porter son marqueur ``.media-root``
   (``services/files.MEDIA_SENTINEL``). S'il manque alors que la racine existe, le volume n'est
   pas monté (ou pas le bon) : refus.
2. **Ensemble référencé vide** : si la base ne référence AUCUN fichier alors que le stock en
   contient, c'est le scénario ci-dessus : refus.
3. **Plafond de volume** : si le nombre de suppressions dépasse ``max(10, 10 % du stock)``, la
   divergence est trop grosse pour être une purge ordinaire : refus.

CONTRAT (respecté par le service backup, ``app.maintenance.backup.run_media_cycle``, qui appelle
``reap_orphans`` directement ; le CLI ``python -m app.maintenance.media`` rend les mêmes verdicts
en codes de sortie) :
- ``0`` : cycle nominal (0 ou n orphelins supprimés) ;
- ``2`` / ``ReapRefused`` : REFUS — anomalie détectée, **rien n'a été supprimé** ; le cycle de
  sauvegarde est un échec et **aucune archive n'est prise** (une archive prise dans cet état,
  puis élaguée avec les bonnes, entérinerait l'anomalie) ;
- autre code non nul / exception : erreur inattendue (la sauvegarde, elle, a lieu : la source est
  intacte).
"""

from __future__ import annotations

import os
import time
from pathlib import Path

from sqlalchemy import func, select

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.logging import get_logger
from app.models import Member
from app.services.files import _FORM_SUBDIR, _PHOTO_SUBDIR, MEDIA_SENTINEL

logger = get_logger("maintenance.media")

# Plafond de suppression : au-delà, le reaper refuse d'agir (garde-fou n°3). Le plancher absolu
# autorise les purges ordinaires d'un petit stock (quelques membres supprimés), le pourcentage
# encadre les gros stocks. Une purge légitime plus large reste possible : elle se fait à la main
# depuis l'onglet Stockage, ou en plusieurs cycles.
REAP_MAX_DELETIONS_FLOOR = 10
REAP_MAX_DELETIONS_RATIO = 0.10


class ReapRefused(Exception):
    """Anomalie détectée : le reaper n'a RIEN supprimé. Sortie CLI en code 2."""


def _deletion_ceiling(stock_count: int) -> int:
    return max(REAP_MAX_DELETIONS_FLOOR, int(stock_count * REAP_MAX_DELETIONS_RATIO))


def _referenced_files(db) -> tuple[set[Path], int]:
    """``(chemins référencés par la base, nombre de lignes membres)``.

    Le compte de lignes est renvoyé avec l'ensemble parce qu'il distingue deux anomalies très
    différentes : « la table membres est vide » (base perdue/re-seedée) et « aucun membre n'a de
    média » (stock entièrement orphelin). Les deux mènent au refus, mais le journal doit dire
    laquelle, sinon l'exploitant ne sait pas quoi réparer.
    """
    root = Path(settings.MEDIA_ROOT)
    referenced: set[Path] = set()
    rows = db.execute(
        select(Member.id, Member.profile_picture_url, Member.membership_form_url)
    ).all()
    for member_id, photo_url, form_url in rows:
        if photo_url:
            referenced.add(root / _PHOTO_SUBDIR / f"{member_id}.bin")
        if form_url:
            referenced.add(root / _FORM_SUBDIR / f"{member_id}.pdf")
    member_count = db.execute(select(func.count()).select_from(Member)).scalar_one()
    return referenced, int(member_count)


def reap_orphans(
    db, *, min_age_seconds: float | None = None, max_deletions: int | None = None
) -> tuple[int, int]:
    """Supprime les fichiers média qu'aucune ligne membre ne référence.

    Un fichier n'est réapé que s'il est À LA FOIS non référencé ET plus vieux que
    ``min_age_seconds`` (par défaut ``settings.MEDIA_REAP_MIN_AGE_SECONDS``). Ce délai de grâce
    est une soupape : un upload écrit son fichier temporaire avant de committer sa référence, et
    le reaper lit la base dans une autre transaction — un fichier tout juste écrit peut donc
    paraître orphelin. Les vrais orphelins sont simplement réapés au cycle suivant.

    Lève ``ReapRefused`` (sans avoir supprimé quoi que ce soit) si l'un des trois garde-fous du
    docstring de module se déclenche. Retourne ``(nb_supprimés, octets_libérés)``.
    """
    if min_age_seconds is None:
        min_age_seconds = settings.MEDIA_REAP_MIN_AGE_SECONDS
    cutoff = time.time() - min_age_seconds

    root = Path(settings.MEDIA_ROOT)
    if not root.is_dir():
        # Rien à faire (première exécution, dev sans média). On ne crée surtout pas la racine
        # ici : ce serait masquer un volume absent.
        logger.warning("media reaper: racine média inexistante (%s) — rien à faire", root)
        return 0, 0

    # Garde-fou n°1 — sentinelle de volume.
    if not (root / MEDIA_SENTINEL).exists():
        raise ReapRefused(
            f"sentinelle {MEDIA_SENTINEL} absente de {root} : le volume média n'est pas monté "
            "(ou MEDIA_ROOT ne pointe pas sur le bon volume)"
        )

    referenced, member_count = _referenced_files(db)

    # Inventaire complet AVANT toute suppression : les garde-fous se décident sur l'ensemble du
    # cycle, jamais fichier par fichier (sinon on aurait déjà détruit la moitié du stock avant de
    # déclencher le refus).
    stock: list[tuple[Path, os.stat_result]] = []
    for subdir in (_PHOTO_SUBDIR, _FORM_SUBDIR):
        directory = root / subdir
        if not directory.is_dir():
            continue
        for path in directory.iterdir():
            if not path.is_file():
                continue
            try:
                stat = path.stat()
            except OSError as exc:  # pragma: no cover - course avec le FS
                logger.warning("media reaper: stat impossible sur %s: %s", path, exc)
                continue
            stock.append((path, stat))

    if not stock:
        return 0, 0

    # Garde-fou n°2 — la base ne référence aucun fichier alors que le stock en contient.
    if not referenced:
        cause = (
            "la table members est VIDE (base perdue, recréée ou mauvaise DATABASE_URL ?)"
            if member_count == 0
            else f"aucun des {member_count} membres ne référence de média"
        )
        raise ReapRefused(
            f"{cause} alors que le stock contient {len(stock)} fichier(s) — "
            "suppression totale refusée"
        )

    candidates: list[tuple[Path, os.stat_result]] = []
    for path, stat in stock:
        if path in referenced:
            continue
        # On ne réape jamais un fichier écrit très récemment (cf. docstring).
        if stat.st_mtime > cutoff:
            logger.info("media reaper: fichier non référencé trop récent, ignoré: %s", path.name)
            continue
        candidates.append((path, stat))

    # Garde-fou n°3 — plafond de volume.
    ceiling = _deletion_ceiling(len(stock)) if max_deletions is None else max_deletions
    if len(candidates) > ceiling:
        raise ReapRefused(
            f"{len(candidates)} suppressions demandées pour un stock de {len(stock)} fichier(s), "
            f"au-delà du plafond de {ceiling} — suppression refusée (divergence anormale entre "
            "la base et le stock média)"
        )

    deleted = 0
    freed = 0
    for path, stat in candidates:
        try:
            path.unlink()
        except OSError as exc:  # pragma: no cover - course avec le FS
            logger.warning("media reaper: suppression impossible de %s: %s", path, exc)
            continue
        deleted += 1
        freed += stat.st_size
        logger.info("media reaper: orphelin supprimé %s (%d octets)", path.name, stat.st_size)
    return deleted, freed


def main() -> int:
    """Point d'entrée CLI. Codes de sortie : 0 = ok, 2 = REFUS (rien supprimé), 1 = erreur."""
    try:
        with SessionLocal() as db:
            deleted, freed = reap_orphans(db)
    except ReapRefused as exc:
        logger.critical(
            "media reaper: REFUS D'AGIR — %s. AUCUN fichier supprimé. Le cycle de sauvegarde "
            "doit être traité comme un échec (aucune archive). Intervention humaine requise.",
            exc,
        )
        return 2
    except Exception:
        logger.exception("media reaper: échec inattendu — aucune suppression garantie")
        return 1
    logger.info(
        "media reaper: terminé — %d fichier(s) orphelin(s) supprimé(s), %d octets libérés",
        deleted,
        freed,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
