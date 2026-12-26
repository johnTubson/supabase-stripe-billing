import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: { default: 'Supabase Stripe Billing', template: '%s · Supabase Stripe Billing' },
  description:
    'Team billing on Supabase and Stripe that recovers from late, repeated and lost webhooks.',
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafafa' },
    { media: '(prefers-color-scheme: dark)', color: '#000000' },
  ],
};

export default function RootLayout({ children }: LayoutProps<'/'>): React.ReactElement {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <a
          href="#main"
          className="bg-ink text-page sr-only z-10 rounded-md px-4 py-2 focus:not-sr-only focus:absolute focus:m-2"
        >
          Skip to Content
        </a>
        {children}
      </body>
    </html>
  );
}
