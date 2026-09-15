import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

interface UseMenuKeyboardOptions {
  /** Index of the item focused when the menu opens (the checked option, say). */
  initialIndex?: number;
  /** Something else floats next to the menu (an error message) and also closes on an outside
   * click: the hook listens while it is shown and calls `onDismiss`. */
  floating?: boolean;
  onDismiss?: () => void;
}

/**
 * The behaviour shared by the app's small pop-up menus (theme, account, « Plus d'actions »),
 * following the ARIA menu-button pattern: the toggle opens the menu and focus moves into it;
 * arrows / Home / End move between items; Escape closes and gives focus back to the toggle; Tab
 * closes and lets focus move on; a pointer press outside closes.
 *
 * Items register through `itemRef(index)`; the caller renders them with `tabIndex={-1}` and a
 * `menuitem`/`menuitemradio` role, and spreads `menuProps` / `toggleProps` on the panel and
 * toggle.
 */
export function useMenuKeyboard({ initialIndex = 0, floating = false, onDismiss }: UseMenuKeyboardOptions = {}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLElement | null)[]>([]);
  const menuId = useId();

  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });

  const listening = open || floating;
  useEffect(() => {
    if (!listening) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      dismissRef.current?.();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [listening]);

  useEffect(() => {
    if (open) itemRefs.current[initialIndex]?.focus();
  }, [open, initialIndex]);

  const close = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  const items = () => itemRefs.current.filter((item): item is HTMLElement => !!item);

  const focusItem = (index: number) => {
    const list = items();
    if (list.length === 0) return;
    list[(index + list.length) % list.length]?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const index = items().indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "ArrowDown":
        focusItem(index + 1);
        break;
      case "ArrowUp":
        focusItem(index - 1);
        break;
      case "Home":
        focusItem(0);
        break;
      case "End":
        focusItem(items().length - 1);
        break;
      case "Escape":
        // Stopped here: on mobile, Escape would otherwise also close the drawer (Layout).
        close();
        break;
      case "Tab":
        setOpen(false);
        return; // focus moves on
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
    }
  };

  return {
    open,
    setOpen,
    close,
    rootRef,
    toggleRef,
    itemRef: (index: number) => (element: HTMLElement | null) => {
      itemRefs.current[index] = element;
    },
    toggleProps: {
      ref: toggleRef,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      "aria-controls": open ? menuId : undefined,
      onKeyDown: onToggleKeyDown,
    },
    menuProps: {
      id: menuId,
      role: "menu" as const,
      onKeyDown: onMenuKeyDown,
    },
  };
}
