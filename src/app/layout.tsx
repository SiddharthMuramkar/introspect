import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';
import { getSiteUrl } from '@/lib/site-url';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });
// Only code uses this face, and code is never the first thing on a page.
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  preload: false,
});

const TITLE = 'Introspect · Claude Certified Architect exam prep';
const DESCRIPTION =
  'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.';

export const metadata: Metadata = {
  metadataBase: getSiteUrl(),
  title: { default: TITLE, template: '%s · Introspect' },
  description: DESCRIPTION,
  applicationName: 'Introspect',
  openGraph: { type: 'website', siteName: 'Introspect', title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image' },
};

export const viewport: Viewport = {
  themeColor: '#0c0f14',
  colorScheme: 'dark',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${hankenGrotesk.variable} ${jetbrainsMono.variable} dark a2ui-dark`}
    >
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
