import type { Mandate } from "../../types/api";
import { compareSchoolYearsDesc, getCurrentSchoolYear } from "../../utils/schoolYear";

/**
 * Groups a member's mandate history by `school_year` and renders it newest
 * first, clearly distinguishing the current school year from past ones
 * (cahier §12.2: "distinguer clairement les années scolaires des mandats
 * précédents et courants").
 */
export function MandateTimeline({ mandates }: { mandates: Mandate[] }) {
  if (mandates.length === 0) {
    return <p className="text-muted">Aucun mandat enregistré.</p>;
  }

  const currentYear = getCurrentSchoolYear();
  const bySchoolYear = new Map<string, Mandate[]>();
  for (const mandate of mandates) {
    const list = bySchoolYear.get(mandate.school_year) ?? [];
    list.push(mandate);
    bySchoolYear.set(mandate.school_year, list);
  }
  const years = Array.from(bySchoolYear.keys()).sort(compareSchoolYearsDesc);

  return (
    <div className="mandate-timeline">
      {years.map((year) => {
        const isCurrent = year === currentYear;
        return (
          <div key={year} className={`mandate-group${isCurrent ? " current" : ""}`}>
            <div className="mandate-group-header">
              {year}
              <span className={`badge ${isCurrent ? "badge-primary" : ""}`}>
                {isCurrent ? "Année en cours" : "Mandat passé"}
              </span>
            </div>
            {bySchoolYear.get(year)!.map((mandate, idx) => (
              <div className="mandate-role" key={idx}>
                <span>{mandate.role}</span>
                <span>{mandate.pole}</span>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
