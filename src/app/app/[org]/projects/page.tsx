import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';

import { Card } from '@/components/card';
import { formatDate } from '@/components/format';
import { PageHeading } from '@/components/page-heading';
import { Skeleton } from '@/components/skeleton';
import { buttonStyles } from '@/components/styles';
import { getPageClient } from '@/server/auth/session';
import { listProjects } from '@/server/orgs/projects';
import { getWorkspace } from '@/server/orgs/workspace';

import { CreateProject } from './create-project';
import { DeleteProject } from './delete-project';

type ProjectsPageProps = PageProps<'/app/[org]/projects'>;

export const metadata: Metadata = { title: 'Projects' };

export default function ProjectsPage(props: ProjectsPageProps): React.ReactElement {
  return (
    <>
      <PageHeading title="Projects">
        The plan sets how many a team can have. Moving down to Free never deletes any.
      </PageHeading>
      <Suspense fallback={<Skeleton label="Loading Projects…" />}>
        <Projects {...props} />
      </Suspense>
    </>
  );
}

async function Projects({ params, searchParams }: ProjectsPageProps): Promise<React.ReactElement> {
  const [{ org }, { before }] = await Promise.all([params, searchParams]);
  const client = await getPageClient();
  const [workspace, { projects, nextCursor }] = await Promise.all([
    getWorkspace(org),
    listProjects(client, org, typeof before === 'string' ? before : undefined),
  ]);
  const { projectCount, maxProjects, canManage, plan } = workspace;
  const full = projectCount >= maxProjects;

  return (
    <Card
      title={`${projectCount} of ${maxProjects} Projects`}
      footer={
        full ? (
          <>
            <span>
              This team has reached the limit of the {plan === 'pro' ? 'Pro' : 'Free'} plan.
            </span>
            {plan === 'free' ? (
              <Link href={`/app/${org}/billing`} className={buttonStyles.secondary}>
                Upgrade to Pro
              </Link>
            ) : null}
          </>
        ) : (
          <CreateProject org={org} />
        )
      }
    >
      {projects.length === 0 ? (
        <p className="text-muted text-sm">No projects here yet.</p>
      ) : (
        <ul className="divide-line divide-y">
          {projects.map(({ id, name, createdAt }) => (
            <li key={id} className="flex min-h-14 items-center justify-between gap-4 py-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{name}</p>
                <p className="text-muted text-sm">Created {formatDate(createdAt)}</p>
              </div>
              {canManage ? <DeleteProject org={org} id={id} name={name} /> : null}
            </li>
          ))}
        </ul>
      )}
      {nextCursor === null ? null : (
        <Link
          href={{ pathname: `/app/${org}/projects`, query: { before: nextCursor } }}
          className="text-sm underline underline-offset-4"
        >
          Older Projects
        </Link>
      )}
    </Card>
  );
}
