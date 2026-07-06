/** Asterisk marking a required form field. Purely visual; the input keeps its own `required`. */
export function RequiredMark() {
  return (
    <span className="required-mark" title="Champ obligatoire" aria-hidden="true">
      *
    </span>
  );
}
