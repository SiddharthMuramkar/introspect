'use client';

import { Hanken_Grotesk } from 'next/font/google';
import { BrandHeader } from '@/components/chrome/BrandHeader';
import { ErrorRecovery, type ErrorRecoveryProps } from '@/components/chrome/ErrorRecovery';
import { LogoLockup } from '@/components/chrome/Logo';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { BRAND_COLORS, PRODUCT_NAME } from '@/lib/brand';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({ subsets: ['latin'], variable: '--font-hanken-grotesk' });

export default function GlobalError(props: ErrorRecoveryProps) {
  return (
    <html lang="en" className={hankenGrotesk.variable}>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: light)"
          content={BRAND_COLORS.lightCanvas}
        />
        <meta
          name="theme-color"
          media="(prefers-color-scheme: dark)"
          content={BRAND_COLORS.darkCanvas}
        />
        <title>{`Something went wrong · ${PRODUCT_NAME}`}</title>
      </head>
      <body className="flex min-h-dvh flex-col bg-canvas text-ink antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-4 focus:py-2 focus:text-ui focus:font-semibold focus:text-canvas focus:outline-2 focus:outline-offset-2 focus:outline-accent"
        >
          Skip to main content
        </a>
        <BrandHeader>
          <a
            href="/"
            aria-label={`${PRODUCT_NAME} home`}
            className="inline-flex min-h-11 shrink-0 items-center gap-2.5 rounded-md py-1.5"
          >
            <LogoLockup alwaysShowWordmark />
          </a>
        </BrandHeader>
        <ErrorRecovery {...props} />
        <SiteFooter />
      </body>
    </html>
  );
}
