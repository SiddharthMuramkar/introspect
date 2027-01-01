import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, JetBrains_Mono } from 'next/font/google';
import { TimezoneCookieSync } from '@/components/chrome/TimezoneCookieSync';
import {
  APPEARANCE_INIT_SCRIPT,
  BRAND_COLORS,
  PRODUCT_NAME,
} from '@/lib/brand';
import {
  MULTI_EXAM_ROOT_DESCRIPTION,
  MULTI_EXAM_ROOT_TITLE,
  MULTI_EXAM_SHARE_IMAGE_ALT,
  SHARE_IMAGE_HEIGHT,
  SHARE_IMAGE_URL,
  SHARE_IMAGE_WIDTH,
  SINGLE_COURSE_ROOT_DESCRIPTION,
  SINGLE_COURSE_ROOT_TITLE,
  SINGLE_COURSE_SHARE_IMAGE_ALT,
  loadVisitorLiveExamsSafe,
} from '@/lib/course/page-metadata';
import { getSiteUrl } from '@/lib/site-url';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });
// Inline code chips appear above the fold in lessons and assessments, so preload JetBrains Mono.
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  preload: true,
});

export async function generateMetadata(): Promise<Metadata> {
  const isNonProdVercel = Boolean(
    process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production'
  );
  const liveExams = await loadVisitorLiveExamsSafe();
  const isMultiExamLive = liveExams.length >= 2;

  const title = isMultiExamLive ? MULTI_EXAM_ROOT_TITLE : SINGLE_COURSE_ROOT_TITLE;
  const description = isMultiExamLive
    ? MULTI_EXAM_ROOT_DESCRIPTION
    : SINGLE_COURSE_ROOT_DESCRIPTION;
  const shareImage = {
    url: SHARE_IMAGE_URL,
    width: SHARE_IMAGE_WIDTH,
    height: SHARE_IMAGE_HEIGHT,
    alt: isMultiExamLive ? MULTI_EXAM_SHARE_IMAGE_ALT : SINGLE_COURSE_SHARE_IMAGE_ALT,
  };

  return {
    metadataBase: getSiteUrl(),
    title: { default: title, template: `%s · ${PRODUCT_NAME}` },
    description,
    applicationName: PRODUCT_NAME,
    openGraph: {
      type: 'website',
      siteName: PRODUCT_NAME,
      title,
      description,
      images: [shareImage],
    },
    twitter: {
      card: 'summary_large_image',
      images: [shareImage],
    },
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
