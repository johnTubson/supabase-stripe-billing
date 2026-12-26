import Link from 'next/link';

import { buttonStyles } from '@/components/styles';

export default function NotFound(): React.ReactElement {
  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-start justify-center gap-4 px-6 py-16"
    >
      <h1 className="text-3xl font-semibold tracking-tighter">Page Not Found</h1>
      <p className="text-muted">
        It does not exist, or it belongs to a team you are not in. Demo teams are deleted after a
        day.
      </p>
      <Link href="/" className={buttonStyles.secondary}>
        Go to the Start Page
      </Link>
    </main>
  );
}
