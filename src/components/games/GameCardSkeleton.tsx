export function GameCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="glass-panel overflow-hidden rounded-[20px]"
    >
      <div className="aspect-[3/2] w-full animate-pulse bg-[var(--surface-elevated)]" />
      <div className="space-y-3 p-5">
        <div className="flex justify-between gap-2">
          <div className="h-3 w-16 animate-pulse rounded bg-[var(--surface-elevated)]" />
          <div className="h-4 w-20 animate-pulse rounded-full bg-[var(--surface-elevated)]" />
        </div>
        <div className="h-5 w-3/4 animate-pulse rounded bg-[var(--surface-elevated)]" />
        <div className="h-3 w-full animate-pulse rounded bg-[var(--surface-elevated)]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-[var(--surface-elevated)]" />
      </div>
    </div>
  );
}
