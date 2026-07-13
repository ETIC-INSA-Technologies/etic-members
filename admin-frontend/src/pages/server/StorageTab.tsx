import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useStorage } from "../../hooks/useSystem";
import { api } from "../../api/client";
import { systemApi } from "../../api/system";
import { useAuth } from "../../auth/AuthContext";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { DeleteButton } from "../../components/DeleteButton";
import { DownloadIcon, TrashIcon } from "../../components/Icons";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBanner } from "../../components/ErrorBanner";
import { Loading } from "../../components/Loading";
import { Modal } from "../../components/Modal";
import { ListControls } from "../../components/ListControls";
import { RowActions } from "../../components/RowActions";
import { BulkActionBar } from "../../components/BulkActionBar";
import { SelectAllCheckbox } from "../../components/SelectAllCheckbox";
import { SortableHeader } from "../../components/SortableHeader";
import { Pagination } from "../../components/Pagination";
import { usePagination } from "../../hooks/usePagination";
import { useRowSelection } from "../../hooks/useRowSelection";
import { formatAge, formatBytes } from "./format";
import { formatDateTime } from "../../utils/date";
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

function StatusBadge({ status }: { status: StoredFileStatus }) {
  if (status === "referenced") return <Badge variant="success">Référencé</Badge>;
  if (status === "orphan") return <Badge variant="warning">Orphelin</Badge>;
  return <Badge>Temporaire</Badge>;
}

/** A file can be previewed when we can locate it on disk (member id) and it is an
 * image or a PDF. In-progress temp writes have no stable id and are skipped. */
function isPreviewable(f: StoredFile): boolean {
  if (!f.member_id || f.status === "temp") return false;
  const ct = f.content_type ?? "";
  return ct.startsWith("image/") || ct === "application/pdf";
}

/** Deletable via the storage endpoint (keyed by member id). Temp files have no stable
 * id and are cleaned automatically, so they get no delete button. */
function isDeletable(f: StoredFile): boolean {
  return !!f.member_id && f.status !== "temp";
}

/** Stable selection key for a file. Deletable files always have a member id, and
 * neither the kind nor a uuid contains ":", so this is unambiguous. */
function fileKey(f: StoredFile): string {
  return `${f.kind}:${f.member_id}`;
}

function StoragePreviewModal({ file, onClose }: { file: StoredFile; onClose: () => void }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let created: string | null = null;
    const controller = new AbortController();
    const path = `/system/storage/file?kind=${file.kind}&member_id=${file.member_id}`;
    api
      .getBlob(path, controller.signal)
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [file]);

  const isPdf = file.content_type === "application/pdf";
  const title = `${KIND_LABELS[file.kind]} — ${file.member_label ?? file.filename}`;

  const footer = objectUrl ? (
    <a className="btn btn-icon" href={objectUrl} download={file.filename}>
      <DownloadIcon />
      Télécharger
    </a>
  ) : null;

  return (
    <Modal title={title} onClose={onClose} className="modal-wide" footer={footer}>
      <div className="media-preview">
        {failed ? (
          <div className="empty-state">Aperçu indisponible pour ce fichier.</div>
        ) : !objectUrl ? (
          <Loading />
        ) : isPdf ? (
          <iframe title={title} src={objectUrl} />
        ) : (
          <img src={objectUrl} alt={title} />
        )}
      </div>
    </Modal>
  );
}

export function StorageTab() {
  const storageQuery = useStorage();
  const [kind, setKind] = useState<"" | StoredFileKind>("");
  const [status, setStatus] = useState<"" | StoredFileStatus>("");
  const [sort, setSort] = useState<{ by: SortKey; dir: SortDir }>({
    by: "modified",
    dir: "desc",
  });
  const { pageSize, setPageSize, offset, setOffset, resetOffset } = usePagination(25);
  const [preview, setPreview] = useState<StoredFile | null>(null);
  const [toDelete, setToDelete] = useState<StoredFile | null>(null);
  const { count, isSelected, toggle, setPageSelection, clear, selectionState, filterSelected } =
    useRowSelection<StoredFile>(fileKey);
  const [confirmBulk, setConfirmBulk] = useState(false);

  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  const deleteMutation = useMutation({
    mutationFn: (f: StoredFile) => systemApi.deleteStorageFile(f.kind, f.member_id as string),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["system-storage"] });
      setToDelete(null);
    },
  });

  const bulkDeleteMutation = useMutation({
    mutationFn: (selected: StoredFile[]) =>
      systemApi.bulkDeleteStorageFiles(
        selected.map((f) => ({ kind: f.kind, member_id: f.member_id as string })),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["system-storage"] });
      clear();
      setConfirmBulk(false);
    },
  });

  // Selection is scoped to the rows on screen; a filter/sort/page change makes it
  // meaningless, so drop it.
  useEffect(() => {
    clear();
  }, [clear, kind, status, sort, offset, pageSize]);

  // system.manage (already required to see the page) lets one delete orphan files;
  // deleting a file a member still references also edits that member, so it additionally
  // needs members.manage (the server enforces it). Mirrors the backend rule so we don't
  // show a button that would 403.
  function canDelete(f: StoredFile): boolean {
    if (!isDeletable(f)) return false;
    return f.status === "referenced" ? hasPermission("eticmembers.members.manage") : true;
  }

  function openPreview(file: StoredFile, target: EventTarget) {
    // Preserve copy/paste: if the user just selected text in the row, a click that
    // ends a selection must NOT open the modal. Also let clicks on the member link
    // (or any other link/button) do their own thing.
    if (window.getSelection()?.toString()) return;
    if (target instanceof Element && target.closest("a, button, input, label")) return;
    if (isPreviewable(file)) setPreview(file);
  }

  function sortBy(key: SortKey) {
    setSort((prev) =>
      prev.by === key
        ? { by: key, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { by: key, dir: "asc" },
    );
    resetOffset();
  }

  const data = storageQuery.data;

  // The endpoint returns the whole inventory at once (bounded by the member count),
  // so filtering, sorting and paging are all done client-side — same list controls
  // as the members/permissions tables, just fed from an in-memory slice.
  const files = useMemo(() => {
    if (!data) return [];
    const filtered = data.files.filter(
      (f) => (!kind || f.kind === kind) && (!status || f.status === status),
    );
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => factor * compareFiles(a, b, sort.by));
  }, [data, kind, status, sort]);

  const pageFiles = files.slice(offset, offset + pageSize);
  const pageDeletable = pageFiles.filter(canDelete);
  const { allSelected, someSelected } = selectionState(pageDeletable);
  const selectedFiles = filterSelected(files);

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
          <div className="stat-label">Espace disque libre</div>
          <div className="stat-value">{formatBytes(data.disk.free_bytes)}</div>
          <div className="stat-hint">sur {formatBytes(data.disk.total_bytes)}</div>
        </div>
      </div>

      <ListControls
        total={files.length}
        offset={offset}
        count={pageFiles.length}
        pageSize={pageSize}
        onPageSizeChange={setPageSize}
        filters={
          <>
            <label className="sr-only" htmlFor="storage-kind">
              Filtrer par type
            </label>
            <select
              id="storage-kind"
              name="kind-filter"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as "" | StoredFileKind);
                resetOffset();
              }}
            >
              <option value="">Tous les types</option>
              <option value="photo">Photos de profil</option>
              <option value="membership_form">Bulletins d'adhésion</option>
            </select>
            <label className="sr-only" htmlFor="storage-status">
              Filtrer par statut
            </label>
            <select
              id="storage-status"
              name="status-filter"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as "" | StoredFileStatus);
                resetOffset();
              }}
            >
              <option value="">Tous les statuts</option>
              <option value="referenced">Référencés</option>
              <option value="orphan">Orphelins</option>
              <option value="temp">Temporaires</option>
            </select>
          </>
        }
      />

      <BulkActionBar
        count={count}
        onClear={clear}
        label={
          <>
            <strong>{count}</strong> fichier{count > 1 ? "s" : ""} sélectionné
            {count > 1 ? "s" : ""}
          </>
        }
      >
        {/* Keeps its label, unlike the per-row buttons: this one acts on a selection whose
            size the wording carries, and an unlabelled bin in a toolbar would not say what
            it deletes. */}
        <Button
          className="btn-icon"
          variant="danger"
          size="sm"
          disabled={bulkDeleteMutation.isPending}
          onClick={() => setConfirmBulk(true)}
        >
          <TrashIcon size={14} />
          Supprimer la sélection
        </Button>
      </BulkActionBar>

      <div className="card">
        {files.length === 0 ? (
          <div className="empty-state">Aucun fichier pour ces critères.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="col-checkbox">
                    <SelectAllCheckbox
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      disabled={pageDeletable.length === 0}
                      onChange={(checked) => setPageSelection(pageDeletable, checked)}
                    />
                  </th>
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
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {pageFiles.map((f) => {
                  const previewable = isPreviewable(f);
                  const selectable = canDelete(f);
                  const selected = isSelected(f);
                  return (
                  <tr
                    key={`${f.kind}/${f.member_id ?? f.filename}`}
                    className={`${previewable ? "is-clickable" : ""}${selected ? " is-selected" : ""}`.trim() || undefined}
                    onClick={previewable ? (e) => openPreview(f, e.target) : undefined}
                    onKeyDown={
                      previewable
                        ? (e) => {
                            if (e.key === "Enter") setPreview(f);
                          }
                        : undefined
                    }
                    tabIndex={previewable ? 0 : undefined}
                    title={previewable ? "Cliquer pour prévisualiser" : undefined}
                  >
                    <td className="col-checkbox">
                      {selectable ? (
                        <>
                          <label
                            className="sr-only"
                            htmlFor={`select-file-${f.kind}-${f.member_id ?? f.filename}`}
                          >
                            Sélectionner ce fichier
                          </label>
                          <input
                            id={`select-file-${f.kind}-${f.member_id ?? f.filename}`}
                            type="checkbox"
                            name="select-row"
                            checked={selected}
                            onChange={() => toggle(f)}
                          />
                        </>
                      ) : null}
                    </td>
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
                    <RowActions>
                      {canDelete(f) ? (
                        <DeleteButton label="ce fichier" onClick={() => setToDelete(f)} />
                      ) : null}
                    </RowActions>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Pagination
        total={files.length}
        limit={pageSize}
        offset={offset}
        onOffsetChange={setOffset}
      />

      <p className="page-footnote">
        répertoire : <span className="mono">{data.directory}</span>
      </p>

      {preview ? (
        <StoragePreviewModal file={preview} onClose={() => setPreview(null)} />
      ) : null}

      {toDelete ? (
        <ConfirmDialog
          title="Supprimer le fichier"
          message={
            toDelete.status === "referenced"
              ? `Supprimer définitivement ${KIND_LABELS[toDelete.kind].toLowerCase()} de ${
                  toDelete.member_label ?? "ce membre"
                } ? La référence du membre sera également retirée. Cette action est irréversible.`
              : `Supprimer définitivement ce fichier (${toDelete.filename}) ? Cette action est irréversible.`
          }
          confirmLabel="Supprimer"
          error={deleteMutation.error}
          busy={deleteMutation.isPending}
          onConfirm={() => deleteMutation.mutate(toDelete)}
          onCancel={() => {
            deleteMutation.reset();
            setToDelete(null);
          }}
        />
      ) : null}

      {confirmBulk ? (
        <ConfirmDialog
          title="Supprimer les fichiers sélectionnés"
          message={
            `Supprimer définitivement ${selectedFiles.length} fichier${
              selectedFiles.length > 1 ? "s" : ""
            } ? Cette action est irréversible.` +
            (selectedFiles.some((f) => f.status === "referenced")
              ? " Les références des membres concernés seront également retirées."
              : "")
          }
          confirmLabel="Supprimer"
          error={bulkDeleteMutation.error}
          busy={bulkDeleteMutation.isPending}
          onConfirm={() => bulkDeleteMutation.mutate(selectedFiles)}
          onCancel={() => {
            bulkDeleteMutation.reset();
            setConfirmBulk(false);
          }}
        />
      ) : null}

    </div>
  );
}
