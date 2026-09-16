import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronIcon } from "./Icons";
import { OverflowMenu } from "./OverflowMenu";
import type { OverflowItem } from "./OverflowMenu";

interface DetailHeaderProps {
  /** The list this record belongs to: the breadcrumb's first step, and the way back. */
  parent?: { label: string; to: string };
  title: string;
  /** Next to the title (Superadmin, Révoquée…); the icons of a critical group. */
  badges?: ReactNode;
  /** Muted line under the title: a technical code, an e-mail. */
  meta?: ReactNode;
  /** Everyday actions, as buttons. */
  actions?: ReactNode;
  /** Rare or destructive actions, behind « Plus d'actions ». */
  overflow?: OverflowItem[];
  /**
   * For a record whose first card already repeats its name: the breadcrumb carries the title
   * alone, actions on the same line, and no heading block underneath. Needs `parent`.
   */
  compact?: boolean;
}

/**
 * The header of every detail page (member, group, application, own profile). A breadcrumb
 * replaces the framed « Retour » button: it says where the record lives and leads back to that
 * list whatever the browser history holds.
 */
export function DetailHeader({
  parent,
  title,
  badges,
  meta,
  actions,
  overflow = [],
  compact = false,
}: DetailHeaderProps) {
  const headerActions =
    actions || overflow.length > 0 ? (
      <div className="header-actions">
        {actions}
        <OverflowMenu items={overflow} />
      </div>
    ) : null;

  // The last crumb is the page's heading here: dropping the <h1> would leave the page without one.
  if (compact && parent) {
    return (
      <div className="detail-header detail-header-compact">
        <nav aria-label="Fil d'Ariane" className="breadcrumb">
          <Link to={parent.to}>{parent.label}</Link>
          <ChevronIcon size={14} />
          <h1 aria-current="page">{title}</h1>
          {badges}
        </nav>
        {headerActions}
      </div>
    );
  }

  return (
    <div className="detail-header">
      {parent ? (
        <nav aria-label="Fil d'Ariane" className="breadcrumb">
          <Link to={parent.to}>{parent.label}</Link>
          <ChevronIcon size={14} />
          <span aria-current="page">{title}</span>
        </nav>
      ) : null}
      <div className="page-header">
        <div>
          <div className="detail-heading">
            <h1>{title}</h1>
            {badges}
          </div>
          {meta ? <p>{meta}</p> : null}
        </div>
        {headerActions}
      </div>
    </div>
  );
}
