"""RESTAURATION depuis le bucket — base de données + archive média APPARIÉE. Le jour du
sinistre, c'est ce module.

    docker compose exec backup python -m app.maintenance.restore --list     # que restaurer ?
    docker compose exec backup python -m app.maintenance.restore --dry-run  # ce qui serait fait
    docker compose exec -e RESTORE_PGUSER=<superuser> -e RESTORE_PGPASSWORD=<secret> \\
        backup python -m app.maintenance.restore                            # le faire (confirmé)
    docker compose exec backup python -m app.maintenance.restore \\
        --pull eticmembers_<ts>.dump --dest /tmp/x                          # ramener seulement

Une sauvegarde qu'on ne sait pas restaurer n'est pas une sauvegarde. Ce module existe pour que
la restauration soit une CAPACITÉ, testée (``backend/tests/test_restore.py`` rejoue un
aller-retour complet sur une base jetable dès qu'un PostgreSQL est joignable), et pas un TODO
dans un README. Il n'y a plus de volume local : TOUT vient du bucket S3 (``services/
backup_storage``), déchiffré et vérifié à la volée dans un répertoire de travail éphémère.

Ce qu'il fait, et pourquoi dans cet ordre :

1. CHOISIT dans le catalogue du bucket : le dump COMPLET (manifeste présent) le plus récent de
   la base d'ETIC Members par défaut — jamais un envoi interrompu, jamais un fichier que la
   chaîne n'a pas vérifié ; ``--dump`` pour une autre base ou un autre instant.
2. APPARIE ce dump avec l'archive média la plus proche dans le temps, et DIT l'écart. Base et
   médias sont deux sauvegardes indépendantes : elles ne sont JAMAIS parfaitement cohérentes
   entre elles ; on minimise l'écart et on le montre. Une base autre qu'``eticmembers`` n'a
   pas de médias : elle se restaure seule (sauf ``--archive`` explicite : l'opérateur sait).
3. RAMÈNE les artefacts (``pull`` : téléchargement, déchiffrement AUTHENTIFIÉ, sha256 du clair
   ET du chiffré contrôlés contre le manifeste — rien ne reste sur le disque sans cela), puis
   REJOUE ``pg_restore --list`` sur le dump : on ne détruit jamais une base vivante sur la foi
   d'un fichier qu'on n'a pas contrôlé.
4. RESTAURE la base en une seule transaction (``--single-transaction`` : la moindre erreur
   annule tout), puis les médias (MEDIA_ROOT devient l'image exacte de l'archive).
5. SIGNALE (et, avec ``--clear-dangling``, RÉPARE) les références média pendantes qui subsistent
   — un membre dont le dump garde la photo mais dont le fichier ne figure pas dans l'archive.

Restaurer une base est une opération d'OPÉRATEUR : elle exige le superuser de l'instance
ETIC Data, que ni ce conteneur ni l'application ne détiennent (``etic_backup`` est en lecture
seule, c'est voulu). ``RESTORE_PGUSER`` / ``RESTORE_PGPASSWORD`` sont fournis à l'exécution ;
``--list``, ``--dry-run`` et ``--pull`` n'en ont pas besoin. Les globals (rôles/GRANTs) se
rejouent à part : ``--pull globals_<ts>.sql`` puis ``psql -f``, puis re-saisie des mots de
passe — ils ne figurent pas dans le dump, c'est voulu.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from app.core.backup_crypto import BackupCryptoError, decrypt_file, parse_key
from app.core.config import settings
from app.core.logging import configure_logging, get_logger
from app.maintenance import backup as backup_service
from app.maintenance.backup import MEMBERS_DATABASE
from app.services import backup_storage as storage

logger = get_logger("maintenance.restore")


class RestoreError(RuntimeError):
    pass


def log(msg: str) -> None:
    print(f"[restore] {msg}")


def warn(msg: str) -> None:
    print(f"[restore] {msg}", file=sys.stderr)


def _key() -> bytes:
    return parse_key(settings.BACKUP_S3_ENCRYPTION_KEY)


def _require_storage() -> None:
    if not storage.is_configured():
        raise RestoreError("stockage des sauvegardes non configuré (BACKUP_S3_BUCKET vide)")
    problem = storage.configuration_problem()
    if problem:
        raise RestoreError(f"stockage des sauvegardes inopérant : {problem}")


# ── pull : ramener un artefact, déchiffré et vérifié ─────────────────────────────────────


def _download(s3, name: str, dest: Path) -> None:
    s3.download_file(storage.bucket(), storage.full_key(name), str(dest))


def _read_manifest(s3, name: str) -> tuple[str, dict[str, str]]:
    text = (
        s3.get_object(Bucket=storage.bucket(), Key=storage.full_key(name))["Body"].read().decode()
    )
    return text, storage.manifest_values(text)


def pull(name: str, dest: Path, *, force: bool = False, s3=None) -> Path:
    """Ramène ``<base>_<ts>.dump`` / ``globals_<ts>.sql`` (avec ou sans son dossier) ou
    ``media/<ts>`` du bucket dans ``dest``, déchiffré et vérifié — le manifeste à côté."""
    _require_storage()
    key = _key()
    s3 = s3 or storage.client()
    dest.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="etic-pull-"))
    try:
        artifact = name.rsplit("/", 1)[-1].removesuffix(storage.ENC_SUFFIX)
        if not name.startswith(storage.MEDIA_PREFIX) and storage.artifact_database(artifact):
            obj_name, man_name = storage.db_object_names(artifact)
            if "/" in name and name.split("/", 1)[0] != storage.artifact_database(artifact):
                raise RestoreError(f"{name} : le dossier ne correspond pas à la base du fichier")
            target = dest / artifact
            if target.exists() and not force:
                raise RestoreError(f"{target} existe déjà (--force pour écraser)")
            manifest_text, values = _read_manifest(s3, man_name)
            enc = work / f"{artifact}.enc"
            _download(s3, obj_name, enc)
            if (exp := values.get("encrypted_sha256")) and exp != storage.sha256_file(enc):
                raise RestoreError(f"{obj_name} : sha256 du chiffré ≠ manifeste (objet altéré)")
            partial = dest / f".{artifact}.partial"
            decrypt_file(enc, partial, key)
            if (exp := values.get("sha256")) and exp != storage.sha256_file(partial):
                partial.unlink(missing_ok=True)
                raise RestoreError(f"{artifact} : sha256 du clair ≠ manifeste")
            partial.replace(target)
            Path(f"{target}.manifest").write_text(manifest_text)
            logger.info("%s ramené dans %s (vérifié)", artifact, dest)
            return target

        if name.startswith(storage.MEDIA_PREFIX):
            ts = name[len(storage.MEDIA_PREFIX) :]
            ts = ts.removesuffix(storage.ENC_SUFFIX).removesuffix(storage.MEDIA_ARCHIVE_SUFFIX)
            if not storage.TS_RE.match(ts):
                raise RestoreError(f"horodatage d'archive média illisible : {ts}")
            obj_name, man_name = storage.media_object_names(ts)
            target = dest / ts
            if target.exists() and not force:
                raise RestoreError(f"{target} existe déjà (--force pour écraser)")
            manifest_text, values = _read_manifest(s3, man_name)
            enc = work / f"{ts}.tar.gz.enc"
            _download(s3, obj_name, enc)
            if (exp := values.get("encrypted_sha256")) and exp != storage.sha256_file(enc):
                raise RestoreError(f"{obj_name} : sha256 du chiffré ≠ manifeste (objet altéré)")
            archive = work / f"{ts}.tar.gz"
            decrypt_file(enc, archive, key)
            extracted = dest / f".{ts}.partial"
            shutil.rmtree(extracted, ignore_errors=True)
            extracted.mkdir()
            with tarfile.open(archive) as tar:
                tar.extractall(extracted, filter="data")
            if (exp := values.get("content_sha256")) and exp != storage.content_sha256(extracted):
                shutil.rmtree(extracted, ignore_errors=True)
                raise RestoreError(f"archive média {ts} : empreinte du contenu ≠ manifeste")
            if target.exists():
                shutil.rmtree(target)
            extracted.replace(target)
            (dest / f"{ts}.manifest").write_text(manifest_text)
            logger.info("archive média %s ramenée dans %s (vérifiée)", ts, dest)
            return target

        raise RestoreError(
            f"nom inconnu : {name} (attendu <base>_<ts>.dump, globals_<ts>.sql ou media/<ts>)"
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)


# ── Plan de restauration ─────────────────────────────────────────────────────────────────


@dataclass
class Plan:
    dump: storage.Artifact | None  # None : --media-only
    target_db: str
    archive: storage.Artifact | None  # None : base seule
    gap_seconds: int  # archive − dump (0 sans dump ou sans archive)
    skipped_dumps: list[storage.Artifact]  # incomplets écartés (plus récents que le choix)


def _human_gap(seconds: int) -> str:
    sign = "après"
    if seconds < 0:
        seconds, sign = -seconds, "avant"
    return f"{seconds // 3600}h{(seconds % 3600) // 60:02d}m {sign} le dump"


def _closest_archive(cat: storage.Catalogue, moment: datetime) -> storage.Artifact | None:
    """L'archive média COMPLÈTE dont l'horodatage est le plus proche du dump : c'est ce qui
    minimise la fenêtre pendant laquelle un média a pu naître ou être purgé sans que l'autre
    côté le sache."""
    archives = cat.complete(storage.MEDIA_TARGET)
    if not archives:
        return None
    return min(archives, key=lambda a: abs((a.taken_at - moment).total_seconds()))


def plan(
    cat: storage.Catalogue,
    *,
    dump_name: str | None = None,
    archive_ts: str | None = None,
    do_db: bool = True,
    do_media: bool = True,
) -> Plan:
    skipped: list[storage.Artifact] = []
    dump: storage.Artifact | None = None
    if do_db or archive_ts is None:
        if dump_name:
            dump = cat.find(dump_name.rsplit("/", 1)[-1])
            if dump is None or dump.target in (storage.GLOBALS_TARGET, storage.MEDIA_TARGET):
                raise RestoreError(f"dump introuvable dans le bucket : {dump_name}")
            if not dump.complete:
                raise RestoreError(
                    f"{dump.name} est INCOMPLET (envoi interrompu, jamais vérifié) : refus de "
                    "restaurer depuis un artefact tronqué."
                )
        else:
            # Le plus récent qui soit COMPLET. Un envoi interrompu n'est PAS un candidat :
            # c'est très exactement le piège que ce module doit refuser de tendre.
            for a in cat.for_target(MEMBERS_DATABASE):
                if a.complete:
                    dump = a
                    break
                skipped.append(a)
            if dump is None:
                raise RestoreError(
                    f"aucun dump COMPLET de {MEMBERS_DATABASE} dans le bucket. --list pour "
                    "l'état des artefacts, --dump pour une autre base."
                )
    target_db = dump.target if dump is not None else MEMBERS_DATABASE

    archive: storage.Artifact | None = None
    gap = 0
    if do_media:
        if archive_ts:
            archive = cat.find(archive_ts)
            if archive is None or archive.target != storage.MEDIA_TARGET:
                raise RestoreError(f"archive média introuvable dans le bucket : {archive_ts}")
            if not archive.complete:
                raise RestoreError(f"l'archive média {archive_ts} est INCOMPLÈTE : refus.")
        elif dump is not None and target_db != MEMBERS_DATABASE:
            # Les médias (photos/bulletins) appartiennent à ETIC Members : un dump d'une AUTRE
            # base de l'instance (eticdocs…) se restaure base seule, sans toucher à MEDIA_ROOT.
            log(f"base {target_db} : aucun média associé — restauration de la base seule.")
        else:
            archive = _closest_archive(cat, dump.taken_at) if dump is not None else None
            if archive is None and dump is not None:
                warn("aucune archive média disponible — la base sera restaurée SANS ses médias.")
                warn("Les photos et bulletins référencés par le dump resteront pendants.")
        if archive is not None and dump is not None:
            gap = int((archive.taken_at - dump.taken_at).total_seconds())
    return Plan(
        dump=dump if do_db else None,
        target_db=target_db,
        archive=archive,
        gap_seconds=gap,
        skipped_dumps=skipped,
    )


def show_inventory(cat: storage.Catalogue, *, s3=None) -> None:
    log("dumps de bases dans le bucket :")
    dumps = [
        a for a in cat.artifacts if a.target not in (storage.GLOBALS_TARGET, storage.MEDIA_TARGET)
    ]
    if not dumps:
        log("  (aucun)")
    for a in dumps:
        state = "OK" if a.complete else "INCOMPLET (envoi interrompu) — INUTILISABLE"
        print(f"  {a.name:<42} {a.size_bytes:>12} octets (chiffrés)  {state}")
    log("globals (rôles/GRANTs — à rejouer avec psql, voir l'en-tête) :")
    for a in cat.for_target(storage.GLOBALS_TARGET):
        print(f"  {a.name:<42} {a.size_bytes:>12} octets  {'OK' if a.complete else 'INCOMPLET'}")
    log("archives média disponibles :")
    archives = cat.for_target(storage.MEDIA_TARGET)
    if not archives:
        log("  (aucune)")
    for a in archives:
        if a.complete:
            count = storage.read_manifest(a, s3=s3).get("file_count", "?")
            print(f"  {a.name:<42} {count} fichier(s)")
        else:
            print(f"  {a.name:<42} INCOMPLÈTE — INUTILISABLE")


def show_plan(p: Plan, *, db_user: str, host: str) -> None:
    print()
    log("PLAN DE RESTAURATION")
    log(f"  base cible     : {db_user or '<RESTORE_PGUSER non fourni>'}@{host}/{p.target_db}")
    for a in p.skipped_dumps:
        warn(f"  dump ignoré (invalide) : {a.name}")
    if p.dump is not None:
        log(f"  dump           : {p.dump.name}  (vérifié : manifeste sha256 + pg_restore --list)")
    else:
        log("  dump           : (ignoré, --media-only)")
    if p.archive is not None:
        log(f"  archive média  : {p.archive.name}  ->  {settings.MEDIA_ROOT}")
        if p.dump is not None:
            log(f"  APPARIEMENT    : archive prise {_human_gap(p.gap_seconds)}")
            if abs(p.gap_seconds) > 6 * 3600:
                warn("  ATTENTION : plus de 6 h séparent le dump de l'archive. Les médias créés ou")
                warn("  purgés dans cet intervalle manqueront (ou seront en trop). Les références")
                warn("  pendantes seront listées à la fin.")
    else:
        log("  archive média  : (ignorée)")
    what = f"le schéma « public » de {p.target_db}"
    if p.archive is not None:
        what += f" ET le contenu de {settings.MEDIA_ROOT}"
    log(f"  ÉCRASE         : {what}")
    print()


# ── Exécution ────────────────────────────────────────────────────────────────────────────


def _connect(host: str, port: int, user: str, password: str, dbname: str):
    import psycopg

    return psycopg.connect(
        host=host, port=port, user=user, password=password, dbname=dbname, autocommit=True
    )


def restore_database(
    dump_path: Path, *, target_db: str, host: str, port: int, user: str, password: str
) -> None:
    log(f"coupure des connexions restantes sur {target_db}")
    with _connect(host, port, user, password, target_db) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = current_database() AND pid <> pg_backend_pid()"
        )
    # pg_restore fait place nette lui-même (--clean --if-exists) et la restauration est
    # ATOMIQUE (--single-transaction : la moindre erreur annule tout). --no-owner
    # --no-privileges + --role=<base>_owner : les objets sont recréés au nom du rôle owner de
    # la base, quels que soient les propriétaires d'origine du dump — les GRANT par défaut
    # owner->app (init_db_roles.sql) s'appliquent alors d'eux-mêmes.
    log("restauration du dump (pg_restore, transaction unique)…")
    res = subprocess.run(
        [
            "pg_restore",
            "-h", host, "-p", str(port), "-U", user, "-d", target_db,
            "--clean", "--if-exists", "--no-owner", "--no-privileges",
            f"--role={target_db}_owner", "--single-transaction", str(dump_path),
        ],
        env={**os.environ, "PGPASSWORD": password},
        capture_output=True,
        text=True,
        timeout=3600,
    )  # fmt: skip
    if res.returncode != 0:
        raise RestoreError(
            "la restauration a ÉCHOUÉ et a été annulée (transaction unique). Le dump reste "
            f"intact. {res.stderr.strip().splitlines()[-1] if res.stderr.strip() else ''}"
        )
    log("base restaurée.")
    # ── Durcissement post-restauration ──────────────────────────────────────────────────
    # `pg_restore --no-privileges` recrée les tables avec les seuls privilèges PAR DÉFAUT
    # (owner -> app, DML complet) : le REVOKE d'immutabilité du journal d'audit (migration
    # 0029_logs_append_only) ne survit donc PAS à une restauration — et Alembic ne le
    # rejouera pas, la table alembic_version restaurée étant déjà à head. On le re-applique
    # ici, sinon le runtime récupérerait silencieusement le droit de réécrire l'historique.
    if target_db == MEMBERS_DATABASE:
        log("durcissement post-restauration : journal d'audit de nouveau immuable pour le runtime")
        try:
            with _connect(host, port, user, password, target_db) as conn:
                conn.execute("REVOKE UPDATE, DELETE, TRUNCATE ON logs FROM eticmembers_app")
        except Exception as exc:  # noqa: BLE001
            warn(f"REVOKE sur logs impossible ({exc}) — à re-appliquer À LA MAIN.")


def restore_media(extracted: Path, root: Path) -> None:
    """MEDIA_ROOT devient l'image exacte de l'archive. Laisser traîner les fichiers d'un état
    antérieur réintroduirait des médias que le dump ne connaît pas."""
    from app.services.files import MEDIA_SENTINEL, ensure_media_root

    log(f"restauration des médias depuis l'archive -> {root}")
    root.mkdir(parents=True, exist_ok=True)
    for child in root.iterdir():
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()
    shutil.copytree(extracted, root, dirs_exist_ok=True)
    if not (root / MEDIA_SENTINEL).exists():
        ensure_media_root()
    log("médias restaurés.")


def check_dangling(
    *,
    host: str,
    port: int,
    user: str,
    password: str,
    target_db: str,
    root: Path,
    clear: bool,
    gap: int,
) -> int:
    log("contrôle des références média pendantes…")
    missing: list[tuple[str, str, str]] = []  # (colonne, id, libellé)
    with _connect(host, port, user, password, target_db) as conn:
        for column, subdir, ext, label in (
            ("profile_picture_url", "photos", "bin", "photo"),
            ("membership_form_url", "membership_forms", "pdf", "bulletin"),
        ):
            rows = conn.execute(f"SELECT id FROM members WHERE {column} IS NOT NULL").fetchall()  # noqa: S608
            for (mid,) in rows:
                if not (root / subdir / f"{mid}.{ext}").is_file():
                    missing.append((column, str(mid), label))
                    print(f"  {label} manquant(e) : {mid}")
        if not missing:
            log("cohérence OK : chaque référence média du dump a son fichier dans l'archive.")
            return 0
        photos = sum(1 for m in missing if m[2] == "photo")
        warn(
            f"{len(missing)} référence(s) pendante(s) : {photos} photo(s), "
            f"{len(missing) - photos} bulletin(s)."
        )
        warn(f"C'est la conséquence directe de l'écart dump ↔ archive ({_human_gap(gap)}).")
        if clear:
            log("--clear-dangling : effacement des références sans fichier.")
            for column, mid, _label in missing:
                conn.execute(f"UPDATE members SET {column} = NULL WHERE id = %s", (mid,))  # noqa: S608
            log("références pendantes effacées (ces membres n'ont plus de photo/bulletin).")
        else:
            warn("Relancez avec --clear-dangling pour effacer ces références (les documents sont")
            warn("perdus, mais la base redevient cohérente et l'UI cesse de pointer vers des")
            warn("fichiers absents).")
    return len(missing)


def run(args: argparse.Namespace, *, s3=None) -> int:
    _require_storage()
    s3 = s3 or storage.client()
    cat = storage.build_catalogue(storage.list_objects(force=True, s3=s3))

    if args.list:
        show_inventory(cat, s3=s3)
        return 0

    host = os.environ.get("RESTORE_PGHOST") or settings.BACKUP_PGHOST
    port = int(os.environ.get("RESTORE_PGPORT") or settings.BACKUP_PGPORT)
    db_user = os.environ.get("RESTORE_PGUSER", "")
    password = os.environ.get("RESTORE_PGPASSWORD", "")

    p = plan(
        cat,
        dump_name=args.dump,
        archive_ts=args.archive,
        do_db=not args.media_only,
        do_media=not args.db_only,
    )
    show_plan(p, db_user=db_user, host=host)
    if args.dry_run:
        log("--dry-run : rien n'a été modifié.")
        return 0

    # La restauration d'une base exige les identifiants de l'OPÉRATEUR (superuser de
    # l'instance) : ce service n'en détient aucun qui puisse écrire quoi que ce soit.
    if p.dump is not None and (not db_user or not password):
        raise RestoreError(
            "identifiants opérateur manquants : relancez avec -e RESTORE_PGUSER=… "
            "-e RESTORE_PGPASSWORD=… (voir l'en-tête de ce module)."
        )
    if not args.yes:
        warn("CETTE OPÉRATION EST DESTRUCTIVE ET IRRÉVERSIBLE.")
        warn("L'API doit être arrêtée (docker compose stop api) pendant la restauration.")
        answer = input(f"[restore] Tapez le nom de la base pour confirmer ({p.target_db}) : ")
        if answer.strip() != p.target_db:
            raise RestoreError("confirmation refusée — rien n'a été modifié.")

    work = Path(tempfile.mkdtemp(prefix="etic-restore-"))
    try:
        dump_path: Path | None = None
        extracted: Path | None = None
        if p.dump is not None:
            log(f"téléchargement et déchiffrement de {p.dump.name}…")
            dump_path = pull(p.dump.key, work, s3=s3)
            # Rejoue pg_restore --list : jamais sur la foi du seul manifeste.
            backup_service.verify_dump(dump_path)
        if p.archive is not None:
            log(f"téléchargement et déchiffrement de l'archive média {p.archive.name}…")
            extracted = pull(p.archive.key, work / "media", s3=s3)
        if dump_path is not None:
            restore_database(
                dump_path,
                target_db=p.target_db,
                host=host,
                port=port,
                user=db_user,
                password=password,
            )
        if extracted is not None:
            restore_media(extracted, Path(settings.MEDIA_ROOT))
        if dump_path is not None and extracted is not None:
            check_dangling(
                host=host,
                port=port,
                user=db_user,
                password=password,
                target_db=p.target_db,
                root=Path(settings.MEDIA_ROOT),
                clear=args.clear_dangling,
                gap=p.gap_seconds,
            )
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print()
    log("RESTAURATION TERMINÉE.")
    log("Redémarrez l'API : docker compose start api")
    return 0


def main(argv: list[str]) -> int:
    configure_logging()
    parser = argparse.ArgumentParser(prog="python -m app.maintenance.restore", description=__doc__)
    parser.add_argument(
        "--list", action="store_true", help="lister ce qui est restaurable, puis quitter"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="tout vérifier et annoncer, sans rien écrire"
    )
    parser.add_argument(
        "--dump", help="dump à restaurer (défaut : le plus récent COMPLET de eticmembers)"
    )
    parser.add_argument(
        "--archive", help="archive média (horodatage) — défaut : la plus proche du dump"
    )
    parser.add_argument("--db-only", action="store_true")
    parser.add_argument("--media-only", action="store_true")
    parser.add_argument("--clear-dangling", action="store_true")
    parser.add_argument(
        "--yes", "-y", action="store_true", help="sans confirmation (scripts / tests)"
    )
    parser.add_argument(
        "--pull", metavar="NOM", help="ramener un artefact dans --dest, sans restaurer"
    )
    parser.add_argument("--dest", help="répertoire de destination de --pull")
    parser.add_argument("--force", action="store_true", help="--pull : écraser un fichier existant")
    args = parser.parse_args(argv)
    try:
        if args.pull:
            if not args.dest:
                parser.error("--pull exige --dest")
            out = pull(args.pull, Path(args.dest), force=args.force)
            log(f"ramené : {out}")
            return 0
        return run(args)
    except (RestoreError, BackupCryptoError) as exc:
        warn(f"FATAL: {exc}")
        return 1
    except Exception as exc:  # noqa: BLE001
        warn(f"FATAL: {storage.error_text(exc)}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
