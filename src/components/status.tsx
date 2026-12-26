export type Tone = 'good' | 'warn' | 'bad' | 'neutral';

const DOT = {
  good: 'bg-good',
  warn: 'bg-warn',
  bad: 'bg-bad',
  neutral: 'bg-muted',
} as const satisfies Record<Tone, string>;

interface StatusProps {
  readonly tone: Tone;
  readonly children: React.ReactNode;
}

export function Status({ tone, children }: StatusProps): React.ReactElement {
  return (
    <span className="inline-flex items-center gap-2 text-sm">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT[tone]}`} />
      {children}
    </span>
  );
}
