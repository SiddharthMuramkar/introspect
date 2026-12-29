import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';
import { TimezoneCookieSync } from '@/components/chrome/TimezoneCookieSync';
import { PRODUCT_NAME } from '@/lib/brand';
import { getSiteUrl } from '@/lib/site-url';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });
// Inline code chips appear above the fold in lessons and assessments, so preload JetBrains Mono.
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  preload: true,
});

const TITLE = `${PRODUCT_NAME} · Claude Certified Architect exam prep`;
const DESCRIPTION =
  'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.';

export function generateMetadata(): Metadata {
  const isNonProdVercel = Boolean(
    process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production'
  );
  return {
    metadataBase: getSiteUrl(),
    title: { default: TITLE, template: `%s · ${PRODUCT_NAME}` },
    description: DESCRIPTION,
    applicationName: PRODUCT_NAME,
    openGraph: {
      type: 'website',
      siteName: PRODUCT_NAME,
      title: TITLE,
      description: DESCRIPTION,
    },
    twitter: { card: 'summary_large_image' },
    ...(isNonProdVercel ? { robots: { index: false, follow: false } } : {}),
  };
}

export const viewport: Viewport = {
  themeColor: '#0d0f12',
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
      className={`${hankenGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-dvh antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-ui focus:font-semibold focus:text-canvas focus:outline-2 focus:outline-offset-2 focus:outline-accent"
        >
          Skip to main content
        </a>
        <TimezoneCookieSync />
        {children}
      </body>
    </html>
  );
}
