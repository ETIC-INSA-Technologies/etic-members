import { useMenuKeyboard } from "../hooks/useMenuKeyboard";
import { EllipsisIcon } from "./Icons";

export interface OverflowItem {
  label: string;
  onSelect: () => void;
  /** Destructive action: red text, and it is always listed last. */
  danger?: boolean;
  disabled?: boolean;
  /** Why the entry is disabled (shown as a tooltip). */
  title?: string;
}

interface OverflowMenuProps {
  items: OverflowItem[];
  label?: string;
}

/**
 * « Plus d'actions » : the rare and destructive actions of a detail page, behind a « … » button,
 * so the header only shows what is done every day. A deletion is never one stray click away,
 * and the confirmation dialog it opens still names what is about to be destroyed.
 */
export function OverflowMenu({ items, label = "Plus d'actions" }: OverflowMenuProps) {
  const menu = useMenuKeyboard();
  if (items.length === 0) return null;

  return (
    <div className="overflow-menu" ref={menu.rootRef}>
      <button
        {...menu.toggleProps}
        type="button"
        className="btn btn-square"
        aria-label={label}
        title={label}
        onClick={() => menu.setOpen((wasOpen) => !wasOpen)}
      >
        <EllipsisIcon />
      </button>
      {menu.open ? (
        <div {...menu.menuProps} aria-label={label} className="theme-menu-panel popover-menu overflow-menu-panel">
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={menu.itemRef(index)}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled || undefined}
              title={item.title}
              className={`theme-menu-item${item.danger ? " is-danger" : ""}`}
              onClick={() => {
                if (item.disabled) return;
                menu.close();
                item.onSelect();
              }}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
