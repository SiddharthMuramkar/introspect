import { ImageResponse } from 'next/og';
import { BRAND_COLORS, PRODUCT_NAME, PRODUCT_TAGLINE } from '@/lib/brand';

export const OPENGRAPH_IMAGE_SIZE = {
  width: 1200,
  height: 630,
} as const;

export const OPENGRAPH_IMAGE_ALT = `${PRODUCT_NAME} · ${PRODUCT_TAGLINE}`;
export const OPENGRAPH_IMAGE_CONTENT_TYPE = 'image/png' as const;

const CARD_BORDER = 'rgba(255, 255, 255, 0.10)';

export interface OpenGraphCard {
  readonly headline: string;
  readonly line: string;
}

/** The card while one Course is live. */
export const SINGLE_COURSE_CARD: OpenGraphCard = {
  headline: PRODUCT_TAGLINE,
  line: '5 exam domains · 38 lessons · 4 mock exams',
};

/** The card once two or more Courses are live, so it names no exam and no counts. */
export const MULTI_EXAM_CARD: OpenGraphCard = {
  headline: 'Practice for your Claude certification exam',
  line: 'Lessons with a live Tutor, Topic Tests, and timed Mock Exams',
};

export function renderOpenGraphImage(card: OpenGraphCard = SINGLE_COURSE_CARD): ImageResponse {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '48px',
          backgroundColor: BRAND_COLORS.darkCanvas,
          color: BRAND_COLORS.darkInk,
          fontFamily:
            'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '64px 72px',
            borderRadius: '28px',
            backgroundColor: BRAND_COLORS.darkSurface,
            border: `1px solid ${CARD_BORDER}`,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '24px',
            }}
          >
            <div
              style={{
                width: '92px',
                height: '92px',
                borderRadius: '22px',
                backgroundColor: BRAND_COLORS.accentDark,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <svg width="92" height="92" viewBox="0 0 32 32" fill="none">
                <path
                  d="M24.5 13.75V20.25Q24.5 24.5 20.25 24.5H11.75Q7.5 24.5 7.5 20.25V11.75Q7.5 7.5 11.75 7.5H18.25"
                  stroke={BRAND_COLORS.white}
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <rect
                  x="12.75"
                  y="12.75"
                  width="6.5"
                  height="6.5"
                  rx="2"
                  fill={BRAND_COLORS.white}
                />
              </svg>
            </div>
            <div
              style={{
                display: 'flex',
                fontSize: 64,
                fontWeight: 600,
                letterSpacing: '-0.02em',
                color: BRAND_COLORS.darkInk,
                lineHeight: 1.05,
              }}
            >
              {PRODUCT_NAME}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
            }}
          >
            <div
              style={{
                display: 'flex',
                fontSize: 46,
                fontWeight: 600,
                letterSpacing: '-0.015em',
                color: BRAND_COLORS.darkInk,
                lineHeight: 1.18,
              }}
            >
              {card.headline}
            </div>
            <div
              style={{
                display: 'flex',
                fontSize: 28,
                fontWeight: 500,
                color: BRAND_COLORS.darkInkMuted,
                lineHeight: 1.4,
              }}
            >
              {card.line}
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...OPENGRAPH_IMAGE_SIZE,
    }
  );
}
