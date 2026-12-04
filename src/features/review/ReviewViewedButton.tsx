import { Check } from "lucide-react";

export function ReviewViewedButton({ viewed, disabled, onToggle }: {
  viewed: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return <button
    className="gitlab-diff-viewed"
    disabled={disabled}
    aria-pressed={viewed}
    title="Viewed state is stored on this device only"
    onClick={onToggle}
  >
    <span className="gitlab-diff-viewed-checkbox" aria-hidden="true">
      {viewed && <Check className="h-3 w-3" />}
    </span>
    {viewed ? "Viewed locally" : "Mark viewed"}
  </button>;
}
