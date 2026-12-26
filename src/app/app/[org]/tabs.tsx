'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

interface TabsProps {
  readonly org: string;
  readonly showLab: boolean;
}

export function Tabs({ org, showLab }: TabsProps): React.ReactElement {
  const pathname = usePathname();
  const tabs = [
    { href: `/app/${org}/projects`, label: 'Projects' },
    { href: `/app/${org}/billing`, label: 'Billing' },
    ...(showLab ? [{ href: `/app/${org}/lab`, label: 'Failure Lab' }] : []),
  ];
  return (
    <nav aria-label="Team" className="-mx-3 flex h-10 text-sm">
      {tabs.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={pathname === href ? 'page' : undefined}
          className="text-muted hover:text-ink aria-[current=page]:text-ink aria-[current=page]:border-ink border-b-2 border-transparent px-3 py-2 whitespace-nowrap"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
