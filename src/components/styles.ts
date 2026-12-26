const BUTTON =
  'inline-flex h-10 cursor-pointer items-center justify-center rounded-md border px-4 text-sm font-medium transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-60 motion-reduce:transition-none';

export const buttonStyles = {
  primary: `${BUTTON} border-ink bg-ink text-page hover:bg-muted hover:border-muted`,
  secondary: `${BUTTON} border-line-strong bg-surface text-ink hover:bg-hover`,
  danger: `${BUTTON} border-line-strong bg-surface text-bad hover:bg-hover hover:border-bad`,
} as const;
