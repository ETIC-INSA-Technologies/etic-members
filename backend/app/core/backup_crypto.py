"""Chiffrement des artefacts de sauvegarde avant leur copie hors site (cahier §21.4).

Les dumps et les snapshots média quittent l'hôte pour un Object Storage tiers (OVH, S3).
Le cahier exige que toute sauvegarde stockée hors de l'infrastructure principale soit
chiffrée ; et une base nominative en clair chez un hébergeur est de toute façon une fuite
qui n'attend que son occasion. Le chiffrement est donc fait ICI, côté client, avec une clé
que seul l'opérateur détient (``BACKUP_S3_ENCRYPTION_KEY``) : le bucket ne contient jamais
un octet lisible, quelle que soit la politique de chiffrement de l'hébergeur.

Format ``ETICBKP1`` (AES-256-GCM par blocs) :

    en-tête  = magic "ETICBKP1" (8 octets) + nonce de fichier (8 octets aléatoires)
    bloc i   = AES-GCM(clé, nonce = nonce_fichier ‖ i (4 octets BE), clair_i, aad_i)
               clair_i : 1 Mio, sauf le dernier (plus court, éventuellement vide)
               aad_i   : magic ‖ 0x01 si dernier bloc, 0x00 sinon

Pourquoi des blocs, et pourquoi le drapeau « dernier » : AES-GCM s'applique d'un seul
tenant en mémoire, or un tar de médias fait des centaines de Mio ; et sans marqueur de fin
authentifié, retirer les derniers blocs d'un fichier chiffré donnerait un fichier qui se
DÉCHIFFRE sans erreur — un dump tronqué qui passe pour bon, très exactement le piège que
toute la chaîne de sauvegarde s'emploie à refuser. Ici, un bloc manquant, altéré, dupliqué
ou déplacé fait échouer l'authentification, et rien n'est écrit sur disque sans elle.

La clé est fournie en hexadécimal (32 octets). Elle n'est JAMAIS dérivée d'un mot de passe
ni stockée à côté des artefacts : la perdre, c'est perdre la copie hors site — c'est le
prix de son intérêt le jour où l'hôte est compromis. Conservez-la dans le gestionnaire de
secrets, hors de l'hôte.
"""

from __future__ import annotations

import os
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC = b"ETICBKP1"
_FILE_NONCE_LEN = 8
HEADER_LEN = len(MAGIC) + _FILE_NONCE_LEN
CHUNK_SIZE = 1 << 20  # 1 Mio de clair par bloc
TAG_LEN = 16  # étiquette d'authentification GCM
_AAD_LAST = MAGIC + b"\x01"
_AAD_MORE = MAGIC + b"\x00"


class BackupCryptoError(ValueError):
    """Fichier chiffré illisible : mauvaise clé, altération, troncature ou format inconnu."""


def parse_key(hex_key: str) -> bytes:
    """32 octets depuis la représentation hexadécimale de ``BACKUP_S3_ENCRYPTION_KEY``."""
    try:
        key = bytes.fromhex(hex_key.strip())
    except ValueError:
        raise BackupCryptoError("la clé de chiffrement n'est pas de l'hexadécimal") from None
    if len(key) != 32:
        raise BackupCryptoError(
            f"la clé de chiffrement fait {len(key)} octets, 32 attendus (openssl rand -hex 32)"
        )
    return key


def encrypted_size(plain_size: int) -> int:
    """Taille EXACTE du fichier chiffré pour un clair de ``plain_size`` octets.

    Déterministe : c'est ce qui permet à l'API — qui ne détient ni la clé ni les fichiers
    chiffrés — de vérifier qu'un objet du bucket a bien la taille attendue pour l'artefact
    local qu'il est censé copier (services/offsite.py).
    """
    chunks = max(1, -(-plain_size // CHUNK_SIZE))  # ceil, au moins un bloc (clair vide)
    return HEADER_LEN + plain_size + TAG_LEN * chunks


def _nonce(file_nonce: bytes, index: int) -> bytes:
    if index >= 1 << 32:  # 4 Pio : jamais atteint, mais un nonce ne se réutilise pas
        raise BackupCryptoError("fichier trop volumineux pour ce format")
    return file_nonce + index.to_bytes(4, "big")


def encrypt_file(src: Path, dst: Path, key: bytes) -> int:
    """Chiffre ``src`` vers ``dst`` (écrasé). Retourne la taille du fichier chiffré."""
    aead = AESGCM(key)
    file_nonce = os.urandom(_FILE_NONCE_LEN)
    written = 0
    with open(src, "rb") as fin, open(dst, "wb") as fout:
        fout.write(MAGIC + file_nonce)
        written += HEADER_LEN
        index = 0
        chunk = fin.read(CHUNK_SIZE)
        while True:
            nxt = fin.read(CHUNK_SIZE)
            last = not nxt
            block = aead.encrypt(_nonce(file_nonce, index), chunk, _AAD_LAST if last else _AAD_MORE)
            fout.write(block)
            written += len(block)
            if last:
                break
            chunk, index = nxt, index + 1
    return written


def decrypt_file(src: Path, dst: Path, key: bytes) -> int:
    """Déchiffre et AUTHENTIFIE ``src`` vers ``dst``. Retourne la taille du clair.

    Lève :class:`BackupCryptoError` (et supprime ``dst``) à la moindre anomalie : aucun
    clair partiel ne survit — un fichier déchiffré présent sur le disque est un fichier
    intègre.
    """
    aead = AESGCM(key)
    block_len = CHUNK_SIZE + TAG_LEN
    written = 0
    try:
        with open(src, "rb") as fin, open(dst, "wb") as fout:
            header = fin.read(HEADER_LEN)
            if len(header) != HEADER_LEN or not header.startswith(MAGIC):
                raise BackupCryptoError(
                    "en-tête ETICBKP1 absent : ce n'est pas un artefact chiffré"
                )
            file_nonce = header[len(MAGIC) :]
            index = 0
            block = fin.read(block_len)
            if not block:
                raise BackupCryptoError("fichier chiffré tronqué : aucun bloc")
            while True:
                nxt = fin.read(block_len)
                last = not nxt
                try:
                    clear = aead.decrypt(
                        _nonce(file_nonce, index), block, _AAD_LAST if last else _AAD_MORE
                    )
                except InvalidTag:
                    raise BackupCryptoError(
                        f"bloc {index} non authentifié : mauvaise clé, fichier altéré ou tronqué"
                    ) from None
                fout.write(clear)
                written += len(clear)
                if last:
                    break
                block, index = nxt, index + 1
    except BaseException:
        try:
            dst.unlink()
        except OSError:
            pass
        raise
    return written
