import { useEffect, useState } from "react";
import { api } from "../api/client";

interface AuthImageProps {
  /** Authenticated media path, e.g. `/members/{id}/photo`. */
  src: string | null | undefined;
  /**
   * Change this value to force a re-fetch when the bytes behind a stable `src`
   * change (e.g. after re-uploading a photo — the URL string stays identical).
   */
  refreshKey?: unknown;
  className?: string;
  alt?: string;
}

/**
 * Renders an image served by an authenticated API endpoint. A plain `<img src>`
 * can't send the `Authorization: Bearer` header, so we fetch the bytes with
 * {@link api.getBlob} and display them through a short-lived object URL that is
 * revoked on unmount / `src` change. Falls back to an empty placeholder while
 * loading or on error.
 */
export function AuthImage({ src, refreshKey, className, alt = "" }: AuthImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!src) {
      setObjectUrl(null);
      return;
    }
    let active = true;
    let created: string | null = null;
    const controller = new AbortController();

    api
      .getBlob(src, controller.signal)
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setObjectUrl(created);
      })
      .catch(() => {
        if (active) setObjectUrl(null);
      });

    return () => {
      active = false;
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [src, refreshKey]);

  if (!objectUrl) return <div className={className} />;
  return <img className={className} src={objectUrl} alt={alt} />;
}
