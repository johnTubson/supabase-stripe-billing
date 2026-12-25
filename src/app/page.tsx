export default function LandingPage(): React.ReactElement {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Supabase Stripe Billing</h1>
      <p className="text-lg text-zinc-600 dark:text-zinc-400">
        Team billing that ends up matching Stripe, even when webhooks are late, repeated or lost.
      </p>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        In development. The demo isn&apos;t ready yet.
      </p>
    </main>
  );
}
