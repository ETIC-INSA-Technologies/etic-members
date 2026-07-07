import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useStorage } from "../../hooks/useSystem";
import { Badge } from "../../components/Badge";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { formatAge, formatBytes, formatDateTime } from "./format";
import type { StoredFile, StoredFileKind, StoredFileStatus } from "../../types/api";

const KIND_LABELS: Record<StoredFileKind, string> = {
  photo: "Photo de profil",
  membership_form: "Bulletin d'adhésion",
};

const CONTENT_TYPE_LABELS: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WEBP",
  "application/pdf": "PDF",
};

type SortDir = "asc" | "desc";
type SortKey = "kind" | "member" | "filename" | "size" | "modified";

function compareFiles(a: StoredFile, b: StoredFile, key: SortKey): number {
  switch (key) {
    case "kind":
      return KIND_LABELS[a.kind].localeCompare(KIND_LABELS[b.kind], "fr");
    case "member":
      return (a.member_label ?? "").localeCompare(b.member_label ?? "", "fr");
    case "filename":
      return a.filename.localeCompare(b.filename);
    case "size":
      return a.size_bytes - b.size_bytes;
    case "modified":
      return a.modified_at.localeCompare(b.modified_at);
  }
}

interface SortableHeaderProps {
  label: string;
  sortKey: SortKey;
  sort: { by: SortKey; dir: SortDir };
  onSort: (key: SortKey) => void;
}

function SortableHeader({ label, sortKey, sort, onSort }: SortableHeaderProps) {
  const active = sort.by === sortKey;
  const arrow = active ? (sort.dir === "asc" ? "▲" : "▼") : "";
  return (
    <th aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className={`sort-header${active ? " is-active" : ""}`}
        onClick={() => onSort(sortKey)}
      >
        {label}
        <span className="sort-arrow" aria-hidden="true">
          {arrow}
        </span>
      </button>
    </th>
  );
}

function StatusBadge({ status }: { status: StoredFileStatus }) {
  if (status === "referenced") return <Badge variant="success">Référencé</Badge>;
  if (status === "orphan") return <Badge variant="warning">Orphelin</Badge>;
  return <Badge>Temporaire</Badge>;
}

export function StorageTab() {
  const storageQuery = useStorage();
  const [kind, setKind] = useState<"" | StoredFileKind>("");
  const [status, setStatus] = useState<"" | StoredFileStatus>("");
  const [sort, setSort] = useState<{ by: SortKey; dir: SortDir }>({
    by: "modified",
    dir: "desc",
  });

  function sortBy(key: SortKey) {
    setSort((prev) =>
      prev.by === key
        ? { by: key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { by: key, dir: "asc" },
    );
  }

  const data = storageQuery.data;

  const files = useMemo(() => {
    if (!data) return [];
    const filtered = data.files.filter(
      (f) => (!kind || f.kind === kind) && (!status || f.status === status),
    );
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => factor * compareFiles(a, b, sort.by));
  }, [data, kind, status, sort]);

  if (storageQuery.isLoading) return <Loading />;
  if (storageQuery.isError) return <ErrorBanner error={storageQuery.error} />;
  if (!data) return null;

  if (!data.available) {
    return (
      <div className="card">
        <div className="empty-state">
          Répertoire de stockage introuvable ({data.directory}) — aucun média n'a encore été
          stocké sur ce serveur.
        </div>
      </div>
    );
  }

  return (
    <div className="stack-gap">
      <div className="stat-grid" style={{ marginBottom: 0 }}>
        <div className="stat-tile">
          <div className="stat-label">Fichiers stockés</div>
          <div className="stat-value">{data.total_count}</div>
          <div className="stat-hint">{formatBytes(data.total_size_bytes)} au total</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Photos de profil</div>
          <div className="stat-value">{data.photos.count}</div>
          <div className="stat-hint">{formatBytes(data.photos.size_bytes)}</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Bulletins d'adhésion</div>
          <div className="stat-value">{data.membership_forms.count}</div>
          <div className="stat-hint">{formatBytes(data.membership_forms.size_bytes)}</div>
        </div>
        <div className="stat-tile">
          <div className="stat-label">Fichiers orphelins</div>
          <div className="stat-value">{data.orphan_count}</div>
          <div className="stat-hint">purgés automatiquement avant chaque sauvegarde</div>
        </div>
      </div>

      <div className="toolbar">
        <select value={kind} onChange={(e) => setKind(e.target.value as "" | StoredFileKind)}>
          <option value="">Tous les types</option>
          <option value="photo">Photos de profil</option>
          <option value="membership_form">Bulletins d'adhésion</option>
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as "" | StoredFileStatus)}
        >
          <option value="">Tous les statuts</option>
          <option value="referenced">Référencés</option>
          <option value="orphan">Orphelins</option>
          <option value="temp">Temporaires</option>
        </select>
        <span className="help-text">
          {files.length} fichier{files.length > 1 ? "s" : ""} · répertoire :{" "}
          <span className="mono">{data.directory}</span>
        </span>
      </div>

      <div className="card">
        {files.length === 0 ? (
          <div className="empty-state">Aucun fichier pour ces critères.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <SortableHeader label="Type" sortKey="kind" sort={sort} onSort={sortBy} />
                  <SortableHeader label="Membre" sortKey="member" sort={sort} onSort={sortBy} />
                  <SortableHeader
                    label="Fichier"
                    sortKey="filename"
                    sort={sort}
                    onSort={sortBy}
                  />
                  <th>Format</th>
                  <SortableHeader label="Taille" sortKey="size" sort={sort} onSort={sortBy} />
                  <SortableHeader
                    label="Modifié"
                    sortKey="modified"
                    sort={sort}
                    onSort={sortBy}
                  />
                  <th>Statut</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={`${f.kind}/${f.filename}`}>
                    <td>
                      <Badge variant={f.kind === "photo" ? "neutral" : "primary"}>
                        {KIND_LABELS[f.kind]}
                      </Badge>
                    </td>
                    <td>
                      {f.member_label && f.member_id ? (
                        <Link to={`/members/${f.member_id}`}>{f.member_label}</Link>
                      ) : (
                        <span className="text-muted">
                          {f.status === "temp" ? "—" : "Membre supprimé"}
                        </span>
                      )}
                    </td>
                    <td className="mono">{f.filename}</td>
                    <td>
                      {f.content_type
                        ? (CONTENT_TYPE_LABELS[f.content_type] ?? f.content_type)
                        : "—"}
                    </td>
                    <td className="num">{formatBytes(f.size_bytes)}</td>
                    <td title={formatDateTime(f.modified_at)}>{formatAge(f.modified_at)}</td>
                    <td>
                      <StatusBadge status={f.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
