import { StartDemo } from './start-demo';

const FACTS = [
  {
    title: 'Events Are Only Signals',
    text: 'A webhook never writes its own contents. It asks for a fresh copy from Stripe, so late and repeated events do no harm.',
  },
  {
    title: 'Lost Events Get Found',
    text: 'A reconciler compares Stripe with the database, repairs what differs and logs both versions.',
  },
  {
    title: 'Teams Stay Apart',
    text: 'Row level security in Postgres decides who reads what. The app cannot forget a check.',
  },
] as const;

export default function LandingPage(): React.ReactElement {
  return (
    <main id="main" className="flex flex-1 flex-col">
      <div className="border-line mx-auto flex w-full max-w-5xl flex-1 flex-col border-x">
        <section className="flex flex-col items-start gap-6 px-6 py-20 sm:px-8 sm:py-28">
          <p className="text-muted font-mono text-sm" translate="no">
            supabase-stripe-billing
          </p>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tighter sm:text-6xl">
            Team Billing That Repairs Itself
          </h1>
          <p className="text-muted max-w-2xl text-lg text-pretty">
            Access always ends up matching Stripe, even when webhooks arrive late, twice, out of
            order or never. Break it yourself and watch it recover.
          </p>
          <StartDemo />
        </section>
        <section
          aria-label="How it works"
          className="border-line divide-line grid divide-y border-y sm:grid-cols-3 sm:divide-x sm:divide-y-0"
        >
          {FACTS.map(({ title, text }) => (
            <div key={title} className="bg-surface flex flex-col gap-2 p-6 sm:px-8">
              <h2 className="font-semibold tracking-tight">{title}</h2>
              <p className="text-muted text-sm leading-6 text-pretty">{text}</p>
            </div>
          ))}
        </section>
        <p className="text-muted px-6 py-8 text-sm sm:px-8">
          A demo in test mode. It takes no real cards and charges nothing.
        </p>
      </div>
    </main>
  );
}
