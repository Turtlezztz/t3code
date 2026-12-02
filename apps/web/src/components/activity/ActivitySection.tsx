import { useId, type ReactNode } from "react";

/** One block of the activity panel: a heading, something beside it, then the block's content. */
export function ActivitySection({
  title,
  aside,
  children,
}: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="border-b border-border/65 px-4 py-4">
      <div className="mb-3 flex min-h-5 items-center justify-between gap-3">
        <h2 id={headingId} className="text-sm font-medium text-foreground">
          {title}
        </h2>
        {aside ? <div className="flex shrink-0 items-center gap-1.5">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function ActivityEmpty({ children }: { readonly children: ReactNode }) {
  return <p className="text-xs text-muted-foreground text-pretty">{children}</p>;
}
