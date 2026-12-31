import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';
import { TimezoneCookieSync } from '@/components/chrome/TimezoneCookieSync';
import {
  APPEARANCE_INIT_SCRIPT,
  BRAND_COLORS,
  PRODUCT_DESCRIPTION,
  PRODUCT_NAME,
  PRODUCT_TAGLINE,
} from '@/lib/brand';
import { getSiteUrl } from '@/lib/site-url';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });
// Inline code chips appear above the fold in lessons and assessments, so preload JetBrains Mono.
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  preload: true,
});

const TITLE = `${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`;

export function generateMetadata(): Metadata {
  const isNonProdVercel = Boolean(
    process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production'
  );
  return {
    metadataBase: getSiteUrl(),
    title: { default: TITLE, template: `%s · ${PRODUCT_NAME}` },
    description: PRODUCT_DESCRIPTION,
    applicationName: PRODUCT_NAME,
    openGraph: {
      type: 'website',
      siteName: PRODUCT_NAME,
      title: TITLE,
      description: PRODUCT_DESCRIPTION,
    },
    twitter: { card: 'summary_large_image' },
    ...(isNonProdVercel ? { robots: { index: false, follow: false } } : {}),
  };
}

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: BRAND_COLORS.lightCanvas },
    { media: '(prefers-color-scheme: dark)', color: BRAND_COLORS.darkCanvas },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${hankenGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <body className="min-h-dvh antialiased">
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_INIT_SCRIPT }} />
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
