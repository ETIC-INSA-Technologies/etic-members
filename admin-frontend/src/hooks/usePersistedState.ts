import { useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext";

/**
 * State kept in localStorage, so a choice made once survives a reload and a navigation away.
 * Meant for list preferences the user *sets* deliberately (a filter, a layout) — never for
 * data, and never for anything a link should be able to carry (that belongs in the URL).
 *
 * The key is namespaced by member id, like {@link useColumnPrefs}: localStorage is scoped to
 * the browser, not to the account, so on a shared machine two people signing in one after the
 * other would otherwise inherit each other's preferences.
 *
 * ``accept`` guards what comes back out: stored values outlive the code that wrote them, so a
 * status removed from the product in a later release must not resurrect itself as a filter no
 * option can clear.
 */
export function usePersistedState<T>(
  storageKey: string,
  fallback: T,
  accept: (value: unknown) => value is T,
) {
  const { me } = useAuth();
  const scopedKey = `${me?.member_id ?? "anon"}:${storageKey}`;

  function load(key: string): T {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return fallback;
      const parsed = JSON.parse(raw) as unknown;
      return accept(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  const [state, setState] = useState(() => ({ key: scopedKey, value: load(scopedKey) }));

  // Signing in — or switching account without a reload — changes the key: re-read that
  // member's own value rather than carrying the previous one over and persisting it under
  // the new key. Recomputing during render keeps the very first paint correct.
  if (state.key !== scopedKey) {
    setState({ key: scopedKey, value: load(scopedKey) });
  }

  useEffect(() => {
    try {
      localStorage.setItem(scopedKey, JSON.stringify(state.value));
    } catch {
      /* ignore quota / private-mode errors */
    }
  }, [scopedKey, state.value]);

  function setValue(value: T) {
    setState((s) => ({ ...s, value }));
  }

  return [state.value, setValue] as const;
}
