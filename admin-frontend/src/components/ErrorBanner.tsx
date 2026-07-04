import { ApiError } from "../api/client";

/**
 * Renders the standard error envelope (ARCHITECTURE.md §8): shows
 * `error.message` prominently and `error.details` (if any) in a collapsible
 * block, matching the brief's "consistent handling of the standard error
 * envelope" requirement.
 */
export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiError ? error.details : null;
  const code = error instanceof ApiError ? error.code : undefined;

  return (
    <div className="alert alert-error" role="alert">
      <div>
        {code ? <strong>{code}: </strong> : null}
        {message}
      </div>
      {details && Object.keys(details).length > 0 ? (
        <details>
          <summary>Détails</summary>
          <pre className="mono">{JSON.stringify(details, null, 2)}</pre>
        </details>
      ) : null}
    </div>
  );
}
