interface CardProps {
  readonly title: string;
  readonly description?: string;
  readonly footer?: React.ReactNode;
  readonly children?: React.ReactNode;
}

export function Card({ title, description, footer, children }: CardProps): React.ReactElement {
  return (
    <section className="border-line bg-surface flex min-w-0 flex-col rounded-xl border">
      <div className="flex flex-1 flex-col gap-4 p-6">
        <header className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {description === undefined ? null : (
            <p className="text-muted text-sm text-pretty">{description}</p>
          )}
        </header>
        {children}
      </div>
      {footer === undefined ? null : (
        <footer className="border-line bg-page flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t px-6 py-3 text-sm">
          {footer}
        </footer>
      )}
    </section>
  );
}
