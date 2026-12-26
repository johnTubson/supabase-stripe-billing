interface PageHeadingProps {
  readonly title: string;
  readonly children: React.ReactNode;
}

export function PageHeading({ title, children }: PageHeadingProps): React.ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <h1 className="text-3xl font-semibold tracking-tighter">{title}</h1>
      <p className="text-muted max-w-2xl text-pretty">{children}</p>
    </div>
  );
}
