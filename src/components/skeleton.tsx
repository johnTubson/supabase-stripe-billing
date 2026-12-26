/** Holds the space of a card that is still loading. */
export function Skeleton({ label }: { readonly label: string }): React.ReactElement {
  return (
    <div role="status" className="border-line bg-surface h-56 rounded-xl border p-6">
      <span className="text-muted text-sm">{label}</span>
    </div>
  );
}
