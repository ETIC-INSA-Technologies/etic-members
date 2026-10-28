#!/usr/bin/env bash
# =============================================================================
# Rouvre les sessions Claude Code restées dans un worktree, un onglet chacune.
# =============================================================================
# Une session entrée dans un worktree (`EnterWorktree`) y range sa transcription :
# `~/.claude/projects/<chemin du worktree encodé>/`. Arrêtée avant d'en ressortir (poste
# éteint, VS Code fermé), elle disparaît de la liste des sessions du checkout principal.
#
# Pour chaque worktree encore présent (`git worktree list`), hors ceux des sous-agents
# (`agent-*`, repris par leur session parente), le script retrouve la transcription la plus
# récente et, si elle n'est pas déjà ouverte ailleurs (VS Code, autre terminal), ouvre une
# fenêtre Windows Terminal avec un onglet par session, sur
# `claude --resume <id>` dans le worktree. La session reprise attend un message : rien ne
# repart seul. Les sous-agents interrompus ne reviennent pas ; leur travail reste dans leur
# worktree.
#
# Poste WSL seulement (`wt.exe`). Code de sortie : 0, ou 1 si rien n'est à rouvrir.
# Usage, depuis la racine d'un dépôt : reprendre-sessions.sh [--liste] (skill
# /methode:reprendre-sessions du plugin methode).
set -euo pipefail

liste=0
case "${1:-}" in
  --liste) liste=1 ;;
  "") ;;
  *) echo "Usage : $0 [--liste]" >&2; exit 2 ;;
esac

config="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
projets="$config/projects"

# Sessions ouvertes : Claude Code inscrit chaque processus dans sessions/<pid>.json, sans
# toujours l'en retirer ; l'entrée vaut si le pid vit encore avec la même heure de démarrage
# (`procStart`, 22ᵉ champ de /proc/<pid>/stat), sinon le pid a été réattribué.
declare -A ouvertes=()
for fiche in "$config"/sessions/*.json; do
  [[ -e "$fiche" ]] || continue
  pid=$(basename "$fiche" .json)
  [[ -r "/proc/$pid/stat" ]] || continue
  debut=$(grep -o '"procStart":"[0-9]*"' "$fiche" | cut -d'"' -f4 || true)
  [[ -n "$debut" && "$(awk '{ print $22 }' "/proc/$pid/stat")" == "$debut" ]] || continue
  id=$(grep -o '"sessionId":"[^"]*"' "$fiche" | cut -d'"' -f4 || true)
  [[ -n "$id" ]] && ouvertes[$id]=1
done

# Le premier worktree listé est toujours le checkout principal.
mapfile -t worktrees < <(git worktree list --porcelain | awk '/^worktree / { print $2 }' | tail -n +2)

onglets=()
for chemin in "${worktrees[@]}"; do
  nom=$(basename "$chemin")
  [[ "$nom" == agent-* ]] && continue
  # Claude Code encode le chemin en remplaçant tout caractère non alphanumérique par « - ».
  dossier="$projets/$(sed 's/[^A-Za-z0-9]/-/g' <<<"$chemin")"
  transcription=$(ls -t -- "$dossier"/*.jsonl 2>/dev/null | head -1 || true)
  if [[ -z "$transcription" ]]; then
    echo "  $nom : aucune session"
    continue
  fi
  id=$(basename "$transcription" .jsonl)
  titre=$(grep -o '"customTitle":"[^"]*"' "$transcription" | tail -1 | cut -d'"' -f4 || true)
  # « ; » coupe la ligne de wt.exe, « | » sépare les champs de l'onglet ci-dessous.
  titre=${titre//[;|]/,}
  titre=${titre:-$nom}
  if [[ -n "${ouvertes[$id]:-}" ]]; then
    echo "  $nom : « $titre » déjà ouverte"
    continue
  fi
  echo "  $nom : « $titre » ($id, $(date -r "$transcription" '+%d/%m %H:%M'))"
  onglets+=("$titre|$chemin|$id")
done

if ((${#onglets[@]} == 0)); then
  echo "Aucune session à rouvrir."
  exit 1
fi
((liste)) && exit 0

if ! command -v wt.exe >/dev/null; then
  echo "wt.exe introuvable : reprendre à la main, dans chaque worktree, claude --resume <id>." >&2
  exit 1
fi

# Un « ; » isolé sépare les onglets pour wt.exe ; la commande de l'onglet n'en contient donc
# aucun. `bash -i` charge ~/.bashrc (PATH vers claude) ; le shell reste ouvert après claude.
args=(-w new)
for onglet in "${onglets[@]}"; do
  IFS='|' read -r titre chemin id <<<"$onglet"
  ((${#args[@]} > 2)) && args+=(";")
  args+=(new-tab --title "$titre" wsl.exe -d "$WSL_DISTRO_NAME" --cd "$chemin" --
    bash -ic "claude --resume $id || true && exec bash")
done
wt.exe "${args[@]}"
echo "${#onglets[@]} session(s) rouverte(s) dans Windows Terminal."
