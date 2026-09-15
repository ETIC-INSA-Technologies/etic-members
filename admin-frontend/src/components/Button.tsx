import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "default" | "primary" | "danger" | "ghost";
export type ButtonSize = "md" | "sm";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual intent. `default` is the neutral/secondary button; `ghost` has no chrome at rest
   * (icon actions repeated down a table). */
  variant?: ButtonVariant;
  /** `md` matches the standard toolbar/header button; `sm` is the compact table variant. */
  size?: ButtonSize;
  children: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  default: "",
  primary: "btn-primary",
  danger: "btn-danger",
  ghost: "btn-ghost",
};

/**
 * The single source of truth for button styling. Every actionable button should
 * render through this so variants and sizes stay uniform across the app; the
 * underlying `.btn*` classes live in index.css.
 *
 * `type` defaults to "button" so a button inside a <form> never submits it by
 * accident — pass `type="submit"` explicitly when that is intended.
 */
export function Button({
  variant = "default",
  size = "md",
  type = "button",
  className,
  children,
  ...rest
}: ButtonProps) {
  const classes = ["btn", VARIANT_CLASS[variant], size === "sm" ? "btn-sm" : "", className]
    .filter(Boolean)
    .join(" ");

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
